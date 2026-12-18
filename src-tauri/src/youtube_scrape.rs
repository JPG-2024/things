//! YouTube scraping through an in-process Chromium (`rustwright`).
//!
//! Port of the external scraper service's YouTube routes: a channel page
//! (video list, avatar and header text) and the owner of a video. They used to
//! be HTTP calls (`/api/profile`, `/api/video`, `/api/scrape`) to a separate
//! Node process; now they are Tauri commands, so the desktop app needs no
//! sidecar and no port.
//!
//! One Chromium is launched lazily and kept for the process lifetime — the
//! local engine is expensive to start and single-page-per-request is enough
//! isolation for our use. Every command runs the synchronous `rustwright` API
//! on a blocking thread so a long scroll never stalls the async runtime.

use std::collections::HashSet;
use std::time::{Duration, Instant};

use rustwright::{ActionOptions, GotoOptions, Page};
use serde::{Deserialize, Serialize};

use crate::browser::{
    navigate, open_page, wait_for_selector, BrowserState, POLL_INTERVAL, SELECTOR_TIMEOUT,
};

const DOMAIN: &str = "youtube.com";

/// Unique videos requested when the caller does not pass a limit.
const DEFAULT_LIMIT: u32 = 450;
/// Hard ceiling: above this the scrape would cost minutes of scrolling.
const MAX_LIMIT: u32 = 1500;
/// YouTube appends roughly this many videos per continuation page.
const ITEMS_PER_BATCH: u32 = 30;
/// Scroll rounds on top of the derived budget, to absorb short batches.
const EXTRA_ROUNDS: u32 = 2;
/// Wait budget per scroll round before recounting unique videos: the deadline
/// of the growth poll, not a blind sleep.
const SCROLL_DELAY: Duration = Duration::from_millis(1500);
/// Wait budget for a round that already looks exhausted, so the
/// `STABLE_ROUNDS` confirmation does not cost two full `SCROLL_DELAY`s.
const QUIET_DELAY: Duration = Duration::from_millis(600);
/// Consecutive quiet rounds before concluding the channel ended.
const STABLE_ROUNDS: u32 = 2;
/// The channel header renders later than the shell and may not exist at all.
const HEADER_TIMEOUT: Duration = Duration::from_secs(5);

/// One video listed on a channel page.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ScrapedVideo {
    pub url: String,
    pub title: String,
}

/// How the scroll ended, for diagnostics and for the caller's UI copy.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ScrollInfo {
    pub limit: u32,
    pub rounds: u32,
    /// `disabled | limit | exhausted | cap`
    pub reason: String,
}

/// A channel page as the scraper returns it.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ScrapedProfile {
    pub id: String,
    #[serde(rename = "profilePath")]
    pub profile_path: String,
    pub videos: Vec<ScrapedVideo>,
    #[serde(rename = "profileImage")]
    pub profile_image: Option<String>,
    #[serde(rename = "pageHeaderText")]
    pub page_header_text: Vec<String>,
    pub scroll: ScrollInfo,
}

/// An authenticated feed page (`history`, liked, watch later).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ScrapedFeed {
    /// `history | liked | watch_later`
    pub feed: String,
    pub videos: Vec<ScrapedVideo>,
    pub scroll: ScrollInfo,
}

/// Watch-page metadata: channel handle, title, publish date and view count.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VideoInfo {
    pub id: String,
    /// Channel handle, e.g. `@syntaxfm`.
    pub profile: String,
    pub title: Option<String>,
    /// ISO date (`YYYY-MM-DD`).
    pub published_at: Option<String>,
    pub view_count: Option<u64>,
}

#[derive(Clone, Debug, PartialEq)]
struct ProfilePath {
    /// `@`, `channel/`, `c/` or `user/`.
    prefix: String,
    id: String,
}

/// Video anchors of the channel page. Embedded verbatim from the scraper
/// service: the title lives either on the anchor itself or in a nested span
/// depending on which renderer YouTube served.
const COLLECT_VIDEOS_JS: &str = r##"(() => Array.from(document.querySelectorAll("#content a[href*='/watch?v=']")).map((a) => {
    const titleEl =
        a.id === 'video-title'
            ? a
            : a.matches('.ytLockupMetadataViewModelTitle')
                ? a.querySelector('span') ?? a
                : a.closest('h3')
                    ? a.querySelector('span') ?? a
                    : null;
    return { url: a.href, title: (titleEl?.innerText ?? '').trim() };
}))()"##;

const SCROLL_TO_BOTTOM_JS: &str =
    "(() => { window.scrollTo(0, document.documentElement.scrollHeight); return true; })()";

/// Cheap progress signal: number of video anchors currently in the DOM.
/// Keep the selector in sync with [`COLLECT_VIDEOS_JS`].
const COUNT_VIDEOS_JS: &str =
    "(() => document.querySelectorAll(\"#content a[href*='/watch?v=']\").length)()";

/// YouTube shows a sign-in prompt instead of feed rows when the profile has
/// no session. Only the DOM is inspected: never the profile or its cookies.
/// The topbar's sign-in control points at `ServiceLogin` in today's UI;
/// `#sign-in-button`/`SignIn` cover older renderers.
const SIGN_IN_PROMPT_JS: &str = r##"(() => document.querySelector('#sign-in-button, a[href*="accounts.google.com/ServiceLogin"], a[href*="accounts.google.com/SignIn"]') !== null)()"##;

/// Budget for the topbar/empty-state prompt: the masthead renders after the
/// shell, so a single read right after `#content` would miss it.
const SIGN_IN_PROBE_TIMEOUT: Duration = Duration::from_secs(5);

const NO_SESSION_ERROR: &str =
    "No YouTube session — log in from Settings → Scraping → Browser sessions.";

/// The avatar, not the banner: the banner is optional and shifts image order.
const PROFILE_IMAGE_JS: &str = r##"(() => {
    const header = document.querySelector('#page-header');
    if (!header) return null;
    const selectors = [
        'yt-avatar-shape img',
        'yt-decorated-avatar-view-model img',
        '#avatar img',
        'ytd-c4-tabbed-header-renderer #avatar img',
    ];
    for (const selector of selectors) {
        const img = header.querySelector(selector);
        if (img?.src) return img.src;
    }
    const fallback = [...header.querySelectorAll('img')].find(
        (img) =>
            img.src.startsWith('https://yt3.googleusercontent.com') &&
            !img.closest('yt-image-banner-view-model, .ytImageBannerViewModelHost')
    );
    return fallback?.src ?? null;
})()"##;

const HEADER_TEXT_JS: &str = r##"(() => {
    const el = document.querySelector('#page-header');
    if (!el) return [];
    return el.innerText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
})()"##;

/// First `@handle` linked from the watch page, plus the metadata shown in the
/// watch header. Every field falls back to another place YouTube renders it.
const VIDEO_INFO_JS: &str = r##"(() => {
    const text = (value) => (typeof value === 'string' ? value.trim() : '');
    const player = globalThis.ytInitialPlayerResponse ?? {};
    const details = player.videoDetails ?? {};
    const microformat = player.microformat?.playerMicroformatRenderer ?? {};
    const meta = (name) => {
        const el = document.querySelector(`meta[name="${name}"], meta[itemprop="${name}"]`);
        return text(el?.content);
    };

    let profile = null;
    for (const anchor of document.querySelectorAll('a[href*="/@"]')) {
        const match = (anchor.href ?? '').match(/\/@([^/?#&]+)/);
        if (match) {
            profile = `@${match[1]}`;
            break;
        }
    }

    const title = [
        document.querySelector('h1.ytd-watch-metadata h1')?.innerText,
        document.querySelector('ytd-watch-metadata #title h1')?.innerText,
        document.querySelector('h1.title yt-formatted-string')?.innerText,
        document.querySelector('h1')?.innerText,
        details.title,
        document.title?.replace(/\s*-\s*YouTube\s*$/i, '')
    ]
        .map(text)
        .find(Boolean) ?? null;

    const rawDate = [
        details.publishDate,
        microformat.publishDate,
        microformat.uploadDate,
        meta('datePublished'),
        meta('uploadDate')
    ]
        .map(text)
        .find(Boolean) ?? '';
    const dateMatch = rawDate.match(/\d{4}-\d{2}-\d{2}/);
    const publishedAt = dateMatch ? dateMatch[0] : null;

    // Exact counts come from the player state; the DOM fallback only accepts
    // digit-group strings so localized compact labels ("1.2M views") never
    // turn into a wrong exact number.
    const parseViews = (value) => {
        if (value === null || value === undefined) return null;
        const raw = String(value).trim();
        if (!raw) return null;
        if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.round(value));
        if (!/^[\d.,\s]+$/.test(raw)) return null;
        const digits = raw.replace(/[^\d]/g, '');
        return digits ? Number(digits) : null;
    };
    const viewCount = parseViews(
        details.viewCount ??
            microformat.viewCount ??
            meta('interactionCount') ??
            document.querySelector('.view-count')?.innerText
    );

    return { profile, title, publishedAt, viewCount };
})()"##;

fn collect_videos(page: &Page) -> Result<Vec<ScrapedVideo>, String> {
    let value = page
        .evaluate(COLLECT_VIDEOS_JS, None, ActionOptions::default())
        .map_err(|error| format!("Video collection failed: {error}"))?;

    serde_json::from_value(value).map_err(|error| format!("Unexpected video list shape: {error}"))
}

/// Playlist and history rows link with `&list=…&index=…`; the canonical watch
/// URL is what dedupe and the unique counter must compare, so feed collection
/// rewrites every URL before counting or scrolling.
fn watch_id(url: &str) -> Option<&str> {
    let query = url.split_once('?')?.1;
    let query = query.split('#').next().unwrap_or(query);
    query
        .split('&')
        .find_map(|pair| pair.strip_prefix("v="))
        .filter(|value| !value.is_empty())
}

fn feed_video(video: ScrapedVideo) -> ScrapedVideo {
    match watch_id(&video.url) {
        Some(id) => ScrapedVideo {
            url: format!("https://www.youtube.com/watch?v={id}"),
            ..video
        },
        None => video,
    }
}

fn collect_page_videos(page: &Page, canonical: bool) -> Result<Vec<ScrapedVideo>, String> {
    let videos = collect_videos(page)?;
    Ok(if canonical {
        videos.into_iter().map(feed_video).collect()
    } else {
        videos
    })
}

fn page_header_text(page: &Page) -> Result<Vec<String>, String> {
    let value = page
        .evaluate(HEADER_TEXT_JS, None, ActionOptions::default())
        .map_err(|error| format!("Header read failed: {error}"))?;

    serde_json::from_value(value).map_err(|error| format!("Unexpected header shape: {error}"))
}

fn profile_image(page: &Page) -> Result<Option<String>, String> {
    let value = page
        .evaluate(PROFILE_IMAGE_JS, None, ActionOptions::default())
        .map_err(|error| format!("Profile image read failed: {error}"))?;

    Ok(value.as_str().map(str::to_string))
}

fn unique_count(videos: &[ScrapedVideo]) -> u32 {
    videos
        .iter()
        .map(|video| video.url.as_str())
        .collect::<HashSet<_>>()
        .len() as u32
}

/// Scroll budget derived from the requested limit instead of a fixed count:
/// height is a poor progress signal because it can stay put while the DOM
/// changes, so rounds are counted in unique videos.
fn max_rounds(limit: u32) -> u32 {
    limit.div_ceil(ITEMS_PER_BATCH) + EXTRA_ROUNDS
}

fn scroll_reason(unique: u32, limit: u32, stable: u32) -> &'static str {
    if unique >= limit {
        "limit"
    } else if stable >= STABLE_ROUNDS {
        "exhausted"
    } else {
        "cap"
    }
}

/// First try is generous (absorbs slow networks); once a round came back
/// quiet, the confirmation rounds shorten so `STABLE_ROUNDS` doesn't cost two
/// full `SCROLL_DELAY`s.
fn wait_budget(quiet_rounds: u32) -> Duration {
    if quiet_rounds == 0 {
        SCROLL_DELAY
    } else {
        QUIET_DELAY
    }
}

fn video_anchor_count(page: &Page) -> Result<u32, String> {
    let value = page
        .evaluate(COUNT_VIDEOS_JS, None, ActionOptions::default())
        .map_err(|error| format!("Video count probe failed: {error}"))?;
    Ok(value.as_u64().unwrap_or(0) as u32)
}

/// Polls the video-anchor count until it grows past `previous` (a new batch
/// landed) or `timeout` expires. rustwright has no `waitForFunction`, so a
/// Rust loop keeps the timeout semantics — same trick as `wait_for_selector`.
fn wait_for_video_growth(page: &Page, previous: u32, timeout: Duration) -> Result<u32, String> {
    let deadline = Instant::now() + timeout;
    loop {
        let count = video_anchor_count(page)?;
        if count > previous || Instant::now() >= deadline {
            return Ok(count);
        }
        std::thread::sleep(POLL_INTERVAL);
    }
}

fn scroll_profile(
    page: &Page,
    videos: &mut Vec<ScrapedVideo>,
    limit: u32,
    canonical: bool,
) -> Result<ScrollInfo, String> {
    let round_budget = max_rounds(limit);
    let mut rounds = 0;
    let mut stable = 0;
    let mut unique = unique_count(videos);

    while rounds < round_budget && unique < limit {
        let before = video_anchor_count(page)?;
        page.evaluate(SCROLL_TO_BOTTOM_JS, None, ActionOptions::default())
            .map_err(|error| format!("Scroll failed: {error}"))?;
        let _ = wait_for_video_growth(page, before, wait_budget(stable))?;

        videos.extend(collect_page_videos(page, canonical)?);
        rounds += 1;

        let next = unique_count(videos);
        stable = if next == unique { stable + 1 } else { 0 };
        unique = next;

        if stable >= STABLE_ROUNDS {
            break;
        }
    }

    Ok(ScrollInfo {
        limit,
        rounds,
        reason: scroll_reason(unique, limit, stable).to_string(),
    })
}

/// First occurrence wins; a later duplicate contributes its title only when the
/// first copy had none (YouTube sometimes ships the anchor before the label).
fn dedupe(videos: Vec<ScrapedVideo>) -> Vec<ScrapedVideo> {
    use std::collections::HashMap;

    let mut out: Vec<ScrapedVideo> = Vec::with_capacity(videos.len());
    let mut index_by_url: HashMap<String, usize> = HashMap::new();

    for video in videos {
        let key = video.url.clone();
        match index_by_url.get(&key).copied() {
            Some(index) => {
                if out[index].title.is_empty() && !video.title.is_empty() {
                    out[index].title = video.title;
                }
            }
            None => {
                index_by_url.insert(key, out.len());
                out.push(video);
            }
        }
    }

    out
}

fn parse_profile_path(raw: &str) -> ProfilePath {
    let trimmed = raw.trim();

    if let Some(rest) = trimmed.strip_prefix('@') {
        return ProfilePath {
            prefix: "@".to_string(),
            id: rest.to_string(),
        };
    }

    for prefix in ["channel/", "c/", "user/"] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            return ProfilePath {
                prefix: prefix.to_string(),
                id: rest.to_string(),
            };
        }
    }

    ProfilePath {
        prefix: "@".to_string(),
        id: trimmed.to_string(),
    }
}

fn normalize_limit(limit: Option<u32>) -> Result<u32, String> {
    match limit {
        None => Ok(DEFAULT_LIMIT),
        Some(0) => Err(format!(
            "Invalid limit: 0 (expected an integer between 1 and {MAX_LIMIT})"
        )),
        Some(value) if value > MAX_LIMIT => Err(format!(
            "Invalid limit: {value} (expected an integer between 1 and {MAX_LIMIT})"
        )),
        Some(value) => Ok(value),
    }
}

fn scrape_profile_sync(
    state: &BrowserState,
    profile_path: &str,
    scroll: bool,
    limit: u32,
) -> Result<ScrapedProfile, String> {
    let parsed = parse_profile_path(profile_path);
    if parsed.id.is_empty() {
        return Err(format!("Invalid profile path: \"{profile_path}\""));
    }

    let browser = state.browser()?;
    let page = open_page(&browser)?;

    let result = (|| -> Result<ScrapedProfile, String> {
        let url = format!("https://{DOMAIN}/{}{}/videos", parsed.prefix, parsed.id);
        navigate(
            &page,
            &url,
            GotoOptions::default().wait_until("domcontentloaded"),
        )
        .map_err(|error| error.message)?;
        wait_for_selector(&page, "#content", SELECTOR_TIMEOUT)?;

        // Channels without a header exist: the wait is best effort, and the
        // reads below simply come back empty.
        let _ = wait_for_selector(&page, "#page-header", HEADER_TIMEOUT);

        let page_header_text = page_header_text(&page)?;
        let profile_image = profile_image(&page)?;

        let mut videos = collect_videos(&page)?;
        let scroll_info = if scroll {
            scroll_profile(&page, &mut videos, limit, false)?
        } else {
            ScrollInfo {
                limit,
                rounds: 0,
                reason: "disabled".to_string(),
            }
        };

        Ok(ScrapedProfile {
            id: parsed.id.clone(),
            profile_path: format!("{}{}", parsed.prefix, parsed.id),
            videos: dedupe(videos),
            profile_image,
            page_header_text,
            scroll: scroll_info,
        })
    })();

    let _ = page.close(Default::default());
    result
}

/// Feed page URL for the supported authenticated destinations.
fn feed_url(feed: &str) -> Result<String, String> {
    Ok(match feed {
        "history" => format!("https://{DOMAIN}/feed/history"),
        "liked" => format!("https://{DOMAIN}/playlist?list=LL"),
        "watch_later" => format!("https://{DOMAIN}/playlist?list=WL"),
        other => return Err(format!("Unknown YouTube feed \"{other}\"")),
    })
}

fn sign_in_prompt_visible(page: &Page) -> Result<bool, String> {
    let value = page
        .evaluate(SIGN_IN_PROMPT_JS, None, ActionOptions::default())
        .map_err(|error| format!("Sign-in prompt probe failed: {error}"))?;

    Ok(value.as_bool().unwrap_or(false))
}

fn wait_for_sign_in_prompt(page: &Page, timeout: Duration) -> Result<bool, String> {
    let deadline = Instant::now() + timeout;
    loop {
        if sign_in_prompt_visible(page)? {
            return Ok(true);
        }
        if Instant::now() >= deadline {
            return Ok(false);
        }
        std::thread::sleep(POLL_INTERVAL);
    }
}

/// A consent interstitial (`consent.youtube.com`) or a login hand-off lands
/// outside the feed; an empty page there is "not signed in", not "empty feed".
fn on_youtube(url: &str) -> bool {
    [
        "://www.youtube.com/",
        "://youtube.com/",
        "://m.youtube.com/",
    ]
    .iter()
    .any(|host| url.contains(host))
}

fn feed_sync(
    state: &BrowserState,
    feed: &str,
    scroll: bool,
    limit: u32,
) -> Result<ScrapedFeed, String> {
    let url = feed_url(feed)?;
    let browser = state.browser()?;
    let page = open_page(&browser)?;

    let result = (|| -> Result<ScrapedFeed, String> {
        navigate(
            &page,
            &url,
            GotoOptions::default().wait_until("domcontentloaded"),
        )
        .map_err(|error| error.message)?;
        wait_for_selector(&page, "#content", SELECTOR_TIMEOUT)?;

        let mut videos = collect_page_videos(&page, true)?;

        // An empty signed-out feed renders a sign-in prompt instead of rows;
        // a consent hand-off lands outside YouTube entirely. An account with
        // a genuinely empty list stays an empty success.
        if videos.is_empty() {
            let url = page.url();
            let outside = !url.is_empty() && !on_youtube(&url);
            if outside || wait_for_sign_in_prompt(&page, SIGN_IN_PROBE_TIMEOUT)? {
                return Err(NO_SESSION_ERROR.to_string());
            }
        }

        let scroll_info = if scroll {
            scroll_profile(&page, &mut videos, limit, true)?
        } else {
            ScrollInfo {
                limit,
                rounds: 0,
                reason: "disabled".to_string(),
            }
        };

        Ok(ScrapedFeed {
            feed: feed.to_string(),
            videos: dedupe(videos),
            scroll: scroll_info,
        })
    })();

    let _ = page.close(Default::default());
    result
}

#[derive(Deserialize)]
struct RawVideoInfo {
    profile: Option<String>,
    title: Option<String>,
    #[serde(rename = "publishedAt")]
    published_at: Option<String>,
    #[serde(rename = "viewCount")]
    view_count: Option<serde_json::Value>,
}

fn non_empty(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn extract_iso_date(raw: &str) -> Option<String> {
    raw.as_bytes().windows(10).find_map(|window| {
        let candidate = std::str::from_utf8(window).ok()?;
        let bytes = candidate.as_bytes();
        let valid = bytes[4] == b'-'
            && bytes[7] == b'-'
            && bytes[..4].iter().all(u8::is_ascii_digit)
            && bytes[5..7].iter().all(u8::is_ascii_digit)
            && bytes[8..].iter().all(u8::is_ascii_digit);
        valid.then(|| candidate.to_string())
    })
}

fn parse_view_count(value: Option<serde_json::Value>) -> Option<u64> {
    match value? {
        serde_json::Value::Number(number) => number.as_u64(),
        serde_json::Value::String(text) => text.trim().parse::<u64>().ok(),
        _ => None,
    }
}

fn parse_video_info(id: &str, value: serde_json::Value) -> Result<VideoInfo, String> {
    let raw: RawVideoInfo = serde_json::from_value(value)
        .map_err(|error| format!("Unexpected video info shape: {error}"))?;
    let profile = non_empty(raw.profile)
        .ok_or_else(|| format!("Could not resolve the channel of video {id}"))?;
    Ok(VideoInfo {
        id: id.to_string(),
        profile,
        title: non_empty(raw.title),
        published_at: raw.published_at.as_deref().and_then(extract_iso_date),
        view_count: parse_view_count(raw.view_count),
    })
}

fn video_info_sync(state: &BrowserState, id: &str) -> Result<VideoInfo, String> {
    let browser = state.browser()?;
    let page = open_page(&browser)?;

    let result = (|| -> Result<VideoInfo, String> {
        let url = format!("https://{DOMAIN}/watch?v={id}");
        navigate(
            &page,
            &url,
            GotoOptions::default().wait_until("domcontentloaded"),
        )
        .map_err(|error| error.message)?;

        // `#content` is a skeleton shell; the owner's @handle anchor renders
        // later, so waiting for it (not for the shell) is what matters.
        wait_for_selector(&page, "a[href*='/@']", SELECTOR_TIMEOUT)?;
        // The watch metadata usually renders next to the owner; best effort,
        // because the player state still carries the fields if the DOM lags.
        let _ = wait_for_selector(&page, "ytd-watch-metadata, h1.title", HEADER_TIMEOUT);

        let value = page
            .evaluate(VIDEO_INFO_JS, None, ActionOptions::default())
            .map_err(|error| format!("Video info read failed: {error}"))?;

        parse_video_info(id, value)
    })();

    let _ = page.close(Default::default());
    result
}

/// Scrapes a channel page: videos, avatar and header text.
///
/// `scroll` loads continuations up to `limit` unique videos; without it only
/// the first DOM batch is read (cheap, ~30 videos).
#[tauri::command]
pub async fn scrape_youtube_profile(
    state: tauri::State<'_, BrowserState>,
    profile_path: String,
    scroll: bool,
    limit: Option<u32>,
) -> Result<ScrapedProfile, String> {
    let limit = normalize_limit(limit)?;
    let state = state.inner().clone();

    tauri::async_runtime::spawn_blocking(move || {
        scrape_profile_sync(&state, &profile_path, scroll, limit)
    })
    .await
    .map_err(|error| format!("Scrape task failed: {error}"))?
}

/// Scrapes an authenticated feed (`history | liked | watch_later`).
///
/// Requires a signed-in profile (Settings → Scraping → Browser sessions):
/// without a session YouTube renders a sign-in prompt and the command fails
/// with an actionable error.
#[tauri::command]
pub async fn scrape_youtube_feed(
    state: tauri::State<'_, BrowserState>,
    feed: String,
    scroll: bool,
    limit: Option<u32>,
) -> Result<ScrapedFeed, String> {
    let limit = normalize_limit(limit)?;
    let state = state.inner().clone();

    tauri::async_runtime::spawn_blocking(move || feed_sync(&state, &feed, scroll, limit))
        .await
        .map_err(|error| format!("Feed scrape task failed: {error}"))?
}

/// Resolves the watch-page info of a video id: owner handle, title, publish
/// date and view count.
#[tauri::command]
pub async fn get_youtube_video_info(
    state: tauri::State<'_, BrowserState>,
    video_id: String,
) -> Result<VideoInfo, String> {
    let state = state.inner().clone();

    tauri::async_runtime::spawn_blocking(move || video_info_sync(&state, &video_id))
        .await
        .map_err(|error| format!("Video info task failed: {error}"))?
}

/// Whether a Chromium binary is available to the scrapers, so the UI can tell
/// "not installed" apart from "the page failed".
#[tauri::command]
pub fn youtube_browser_status(state: tauri::State<'_, BrowserState>) -> bool {
    state.inner().is_available()
}

/// Stores the Chromium path the scraper should use (`None`/empty = discover).
#[tauri::command]
pub fn set_youtube_browser_path(
    state: tauri::State<'_, BrowserState>,
    path: Option<String>,
) -> Result<(), String> {
    state.inner().set_executable_path(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn video(url: &str, title: &str) -> ScrapedVideo {
        ScrapedVideo {
            url: url.to_string(),
            title: title.to_string(),
        }
    }

    #[test]
    fn parse_profile_path_keeps_every_supported_prefix() {
        assert_eq!(
            parse_profile_path("@syntaxfm"),
            ProfilePath {
                prefix: "@".to_string(),
                id: "syntaxfm".to_string()
            }
        );
        assert_eq!(
            parse_profile_path("channel/UC123"),
            ProfilePath {
                prefix: "channel/".to_string(),
                id: "UC123".to_string()
            }
        );
        assert_eq!(
            parse_profile_path("c/SomeName"),
            ProfilePath {
                prefix: "c/".to_string(),
                id: "SomeName".to_string()
            }
        );
        assert_eq!(
            parse_profile_path("user/legacy"),
            ProfilePath {
                prefix: "user/".to_string(),
                id: "legacy".to_string()
            }
        );
    }

    #[test]
    fn parse_profile_path_falls_back_to_a_handle_and_trims() {
        assert_eq!(
            parse_profile_path("  bareName  "),
            ProfilePath {
                prefix: "@".to_string(),
                id: "bareName".to_string()
            }
        );
    }

    #[test]
    fn normalize_limit_defaults_and_bounds_the_request() {
        assert_eq!(normalize_limit(None).unwrap(), DEFAULT_LIMIT);
        assert_eq!(normalize_limit(Some(1)).unwrap(), 1);
        assert_eq!(normalize_limit(Some(MAX_LIMIT)).unwrap(), MAX_LIMIT);
        assert!(normalize_limit(Some(0)).is_err());
        assert!(normalize_limit(Some(MAX_LIMIT + 1)).is_err());
    }

    #[test]
    fn feed_url_maps_the_three_authenticated_destinations() {
        assert_eq!(
            feed_url("history").unwrap(),
            "https://youtube.com/feed/history"
        );
        assert_eq!(
            feed_url("liked").unwrap(),
            "https://youtube.com/playlist?list=LL"
        );
        assert_eq!(
            feed_url("watch_later").unwrap(),
            "https://youtube.com/playlist?list=WL"
        );
        assert!(feed_url("subscriptions").is_err());
    }

    #[test]
    fn on_youtube_accepts_feed_hosts_and_rejects_offsite_landings() {
        assert!(on_youtube("https://www.youtube.com/feed/history"));
        assert!(on_youtube("https://youtube.com/playlist?list=LL"));
        assert!(on_youtube("https://m.youtube.com/feed/history"));
        assert!(!on_youtube("https://consent.youtube.com/m?continue=x"));
        assert!(!on_youtube(""));
    }

    #[test]
    fn watch_id_reads_the_video_param() {
        assert_eq!(
            watch_id("https://www.youtube.com/watch?v=abc123"),
            Some("abc123")
        );
        assert_eq!(
            watch_id("https://www.youtube.com/watch?v=abc123&list=LL&index=4"),
            Some("abc123")
        );
        assert_eq!(
            watch_id("https://www.youtube.com/watch?list=LL&v=abc123#t=10"),
            Some("abc123")
        );
        assert_eq!(watch_id("https://www.youtube.com/playlist?list=LL"), None);
        assert_eq!(watch_id("https://www.youtube.com/watch?v="), None);
        assert_eq!(watch_id("https://www.youtube.com/@syntaxfm"), None);
    }

    #[test]
    fn feed_video_rewrites_playlist_rows_to_the_canonical_url() {
        assert_eq!(
            feed_video(video(
                "https://www.youtube.com/watch?v=abc123&list=LL&index=4",
                "A"
            )),
            video("https://www.youtube.com/watch?v=abc123", "A")
        );
        assert_eq!(
            feed_video(video("https://www.youtube.com/@syntaxfm", "Not a video")),
            video("https://www.youtube.com/@syntaxfm", "Not a video")
        );
    }

    #[test]
    fn max_rounds_is_derived_from_the_limit() {
        assert_eq!(max_rounds(1), 3);
        assert_eq!(max_rounds(30), 3);
        assert_eq!(max_rounds(31), 4);
        assert_eq!(max_rounds(DEFAULT_LIMIT), 17);
        assert_eq!(max_rounds(MAX_LIMIT), 52);
    }

    #[test]
    fn scroll_reason_reports_why_the_scroll_stopped() {
        assert_eq!(scroll_reason(10, 10, 0), "limit");
        assert_eq!(scroll_reason(5, 10, STABLE_ROUNDS), "exhausted");
        assert_eq!(scroll_reason(5, 10, 0), "cap");
    }

    #[test]
    fn wait_budget_is_full_on_first_round_and_short_on_quiet_rounds() {
        assert_eq!(wait_budget(0), SCROLL_DELAY);
        assert_eq!(wait_budget(1), QUIET_DELAY);
        assert_eq!(wait_budget(STABLE_ROUNDS), QUIET_DELAY);
    }

    #[test]
    fn dedupe_keeps_the_first_copy_and_fills_a_missing_title() {
        let videos = vec![
            video("https://youtu.be/a", ""),
            video("https://youtu.be/b", "B"),
            video("https://youtu.be/a", "A"),
        ];

        assert_eq!(
            dedupe(videos),
            vec![
                video("https://youtu.be/a", "A"),
                video("https://youtu.be/b", "B")
            ]
        );
    }

    #[test]
    fn dedupe_never_overwrites_an_existing_title() {
        let videos = vec![
            video("https://youtu.be/a", "First"),
            video("https://youtu.be/a", "Second"),
        ];

        assert_eq!(dedupe(videos), vec![video("https://youtu.be/a", "First")]);
    }

    #[test]
    fn unique_count_counts_urls_not_entries() {
        let videos = vec![
            video("https://youtu.be/a", "A"),
            video("https://youtu.be/a", "A again"),
            video("https://youtu.be/b", "B"),
        ];

        assert_eq!(unique_count(&videos), 2);
    }

    // Live selectors check. Ignored because it needs Chromium and network; run
    // it by hand after YouTube changes its markup:
    //
    //   cargo test --manifest-path src-tauri/Cargo.toml --lib live_ -- --ignored
    #[test]
    #[ignore = "needs Chromium and network access"]
    fn live_syntaxfm_channel_returns_videos() {
        let state = BrowserState::default();
        let profile =
            scrape_profile_sync(&state, "@syntaxfm", false, 5).expect("channel scrape failed");
        state.close_browser();

        assert_eq!(profile.id, "syntaxfm");
        assert_eq!(profile.profile_path, "@syntaxfm");
        assert!(!profile.videos.is_empty(), "no videos were collected");
        assert!(profile
            .videos
            .iter()
            .all(|video| video.url.contains("watch?v=")));
    }

    /// Exercises the growth-poll scroll path: a small limit keeps it to a
    /// handful of rounds.
    #[test]
    #[ignore = "needs Chromium and network access"]
    fn live_syntaxfm_channel_scroll_reaches_limit() {
        let state = BrowserState::default();
        let limit = 60;
        let profile =
            scrape_profile_sync(&state, "@syntaxfm", true, limit).expect("channel scrape failed");
        state.close_browser();

        let unique = unique_count(&profile.videos);
        assert!(unique >= limit, "scroll stopped early: {unique}/{limit}");
        assert_eq!(profile.scroll.reason, "limit");
        assert!(profile.scroll.rounds > 0);
    }

    #[test]
    fn parse_video_info_reads_owner_title_date_and_views() {
        let info = parse_video_info(
            "abc123",
            serde_json::json!({
                "profile": " @syntaxfm ",
                "title": "  Episode 1  ",
                "publishedAt": "2026-12-17T10:00:00Z",
                "viewCount": 1234567
            }),
        )
        .expect("valid video info");

        assert_eq!(info.id, "abc123");
        assert_eq!(info.profile, "@syntaxfm");
        assert_eq!(info.title.as_deref(), Some("Episode 1"));
        assert_eq!(info.published_at.as_deref(), Some("2026-12-17"));
        assert_eq!(info.view_count, Some(1234567));
    }

    #[test]
    fn parse_video_info_accepts_missing_optional_fields() {
        let info = parse_video_info(
            "abc123",
            serde_json::json!({
                "profile": "@syntaxfm",
                "title": "   ",
                "publishedAt": null,
                "viewCount": "42"
            }),
        )
        .expect("valid video info");

        assert_eq!(info.title, None);
        assert_eq!(info.published_at, None);
        assert_eq!(info.view_count, Some(42));
    }

    #[test]
    fn parse_video_info_rejects_a_missing_owner() {
        let error = parse_video_info(
            "abc123",
            serde_json::json!({ "profile": null, "title": "Episode" }),
        )
        .expect_err("owner is required");

        assert!(error.contains("Could not resolve the channel of video abc123"));
    }

    #[test]
    fn extract_iso_date_finds_the_embedded_date() {
        assert_eq!(
            extract_iso_date("2026-12-17T10:00:00Z"),
            Some("2026-12-17".to_string())
        );
        assert_eq!(extract_iso_date("not a date"), None);
    }

    #[test]
    #[ignore = "needs Chromium and network access"]
    fn live_video_info_reads_handle_title_date_and_views() {
        let state = BrowserState::default();
        let info = video_info_sync(&state, "dQw4w9WgXcQ").expect("video info scrape failed");
        state.close_browser();

        assert!(info.profile.starts_with('@'), "got {:?}", info.profile);
        assert!(info.title.as_deref().is_some_and(|title| !title.is_empty()));
        assert!(info
            .published_at
            .as_deref()
            .is_some_and(|date| date.len() == 10));
        assert!(info.view_count.is_some());
    }

    // Authenticated feeds: these need the app profile to hold a live YouTube
    // session (Settings → Scraping → Browser sessions → Log in). Point
    // `THINGS_BROWSER_PROFILE` at `app_data_dir()/browser_profile` so the test
    // launches on the same profile the app signed in.
    fn live_feed(feed: &str) -> ScrapedFeed {
        let profile = std::env::var("THINGS_BROWSER_PROFILE")
            .expect("set THINGS_BROWSER_PROFILE to app_data_dir()/browser_profile");
        let state = BrowserState::default();
        state
            .set_profile_dir(Some(profile))
            .expect("profile dir setup");
        let scraped = feed_sync(&state, feed, false, 30).expect("feed scrape failed");
        state.close_browser();
        scraped
    }

    #[test]
    #[ignore = "needs a logged-in Chromium profile and network"]
    fn live_feed_history_returns_videos() {
        let feed = live_feed("history");
        assert!(!feed.videos.is_empty(), "no videos were collected");
        assert!(feed.videos.iter().all(|video| !video.title.is_empty()));
    }

    #[test]
    #[ignore = "needs a logged-in Chromium profile and network"]
    fn live_feed_liked_returns_videos() {
        let feed = live_feed("liked");
        assert!(!feed.videos.is_empty(), "no videos were collected");
    }

    #[test]
    #[ignore = "needs a logged-in Chromium profile and network"]
    fn live_feed_watch_later_returns_videos() {
        let feed = live_feed("watch_later");
        assert!(!feed.videos.is_empty(), "no videos were collected");
    }
}

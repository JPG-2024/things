//! Web article extraction, in-process.
//!
//! Port of the external scraper service's `/api/article` path (markdown,
//! `render: "auto"`), reduced to its browser branch: Chromium renders the
//! page and Readability in Rust (`readabilityrs`) extracts the markdown from
//! the rendered DOM, so JS-driven pages are read like the browser sees them.
//!
//! Every arbitrary URL goes through [`require_public_url`] and
//! [`assert_public_host`]: the app fetches client-supplied URLs, so private,
//! loopback and link-local hosts are refused before the navigation, and the
//! page the browser actually landed on is vetted again afterwards.
//! Residual: Chromium follows HTTP and JS redirects on its own, so a redirect
//! into a private host does get requested — the landing check keeps its
//! content from being extracted and returned, but the request is not
//! prevented.

use std::collections::HashSet;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, ToSocketAddrs};
use std::time::Duration;

use rustwright::{ActionOptions, GotoOptions, Page};
use serde::{Deserialize, Serialize};
use url::Url;

use crate::browser::{navigate, open_page, BrowserState};

/// Browser navigation budget.
const BROWSER_TIMEOUT_MS: f64 = 20_000.0;
/// Grace period after `domcontentloaded` so SPA shells can mount content.
const PAGE_SETTLE: Duration = Duration::from_millis(800);
/// Extracted content below this many visible characters counts as a failure
/// (SPA skeletons, cookie walls, pages whose body never mounted).
const MIN_CONTENT_CHARS: usize = 200;

/// What the frontend receives: the markdown body and the page title.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ExtractedArticle {
    /// Page title, or `null` when the extractor found none.
    pub title: Option<String>,
    /// Article body as markdown.
    pub content: String,
    /// Metadata image of the page (og:image, twitter:image, JSON-LD), or
    /// `null` when the page declares none. Always an absolute http(s) URL.
    pub image: Option<String>,
}

impl ExtractedArticle {
    fn is_confident(&self) -> bool {
        self.content.chars().count() >= MIN_CONTENT_CHARS
    }
}

/// One same-domain link found on a page.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ExtractedLink {
    /// Absolute http(s) URL, fragment stripped.
    pub url: String,
    /// Anchor text (or its `title`/`aria-label`/`img alt` fallback), or `null`
    /// when the page gives no description.
    pub description: Option<String>,
}

/// Anchor as the in-page collector sees it: `href` already resolved by the
/// browser and a description that may be empty.
#[derive(Deserialize)]
struct RawLink {
    url: String,
    description: String,
}

/// A scrape failure. The message is what the command surfaces to the frontend.
#[derive(Debug)]
struct ScrapeError {
    message: String,
}

impl ScrapeError {
    fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }

    fn private(host: &str) -> Self {
        Self::new(format!(
            "Refusing to fetch private/loopback host \"{host}\" (SSRF protection)"
        ))
    }

    fn dns(host: &str) -> Self {
        Self::new(format!("Host \"{host}\" could not be resolved"))
    }

    fn extraction_empty(url: &Url) -> Self {
        Self::new(format!("No main content extracted from {url}"))
    }
}

/// Parses and validates a client-supplied URL: absolute, http(s) only, no
/// embedded credentials.
fn require_public_url(raw: &str) -> Result<Url, ScrapeError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ScrapeError::new("url is required"));
    }

    let parsed =
        Url::parse(trimmed).map_err(|_| ScrapeError::new("url is not a valid absolute URL"))?;

    match parsed.scheme() {
        "http" | "https" => {}
        other => {
            return Err(ScrapeError::new(format!(
                "Unsupported URL scheme \"{other}\""
            )))
        }
    }

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(ScrapeError::new(
            "URLs with embedded credentials are not allowed",
        ));
    }

    Ok(parsed)
}

/// SSRF guard: refuses any host that is (or resolves to) a private, loopback
/// or link-local address. Fail closed: unparseable/unresolvable counts as
/// rejected, and one bad address in the DNS answer is enough.
fn assert_public_host(host: &str, port: u16) -> Result<(), ScrapeError> {
    // `Url::host_str` keeps the brackets of an IPv6 literal.
    let literal = host
        .strip_prefix('[')
        .and_then(|value| value.strip_suffix(']'))
        .unwrap_or(host);

    if let Ok(ip) = literal.parse::<IpAddr>() {
        return if is_private_ip(ip) {
            Err(ScrapeError::private(host))
        } else {
            Ok(())
        };
    }

    let addresses = (host, port)
        .to_socket_addrs()
        .map_err(|_| ScrapeError::dns(host))?
        .collect::<Vec<_>>();

    if addresses.is_empty() {
        return Err(ScrapeError::dns(host));
    }

    if addresses.iter().any(|address| is_private_ip(address.ip())) {
        return Err(ScrapeError::private(host));
    }

    Ok(())
}

fn is_private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_private_ipv4(v4),
        IpAddr::V6(v6) => is_private_ipv6(v6),
    }
}

fn is_private_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();

    a == 0 // 0.0.0.0/8 ("this network")
        || a == 10 // 10.0.0.0/8
        || a == 127 // loopback
        || (a == 100 && (64..=127).contains(&b)) // 100.64.0.0/10 (CGNAT)
        || (a == 169 && b == 254) // 169.254.0.0/16 (link-local, cloud metadata)
        || (a == 172 && (16..=31).contains(&b)) // 172.16.0.0/12
        || (a == 192 && b == 168) // 192.168.0.0/16
}

fn is_private_ipv6(ip: Ipv6Addr) -> bool {
    // IPv4-mapped addresses (::ffff:192.168.0.1) inherit the IPv4 rules.
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_private_ipv4(v4);
    }

    if ip.is_unspecified() || ip.is_loopback() {
        return true;
    }

    let first = ip.segments()[0];

    // Unique local fc00::/7 (fc00..fdff) and link-local fe80::/10 (fe80..febf).
    first & 0xfe00 == 0xfc00 || first & 0xffc0 == 0xfe80
}

/// What a render produced: the DOM of the page and where the browser ended up.
struct FetchedHtml {
    html: String,
    final_url: Url,
}

/// Vets the page the browser actually landed on. Chromium follows HTTP and JS
/// redirects on its own, so the check on the original URL says nothing about
/// where the page ended up. Fail closed: an URL the final host cannot be read
/// from (`about:blank`) is refused too.
fn assert_public_landing(url: &Url) -> Result<(), ScrapeError> {
    assert_public_host(
        url.host_str().unwrap_or_default(),
        url.port_or_known_default().unwrap_or(443),
    )
}

/// Navigates to `url` in the shared Chromium and hands the rendered page plus
/// its final URL to `extract`. The page is closed afterwards, whatever the
/// outcome.
///
/// The guard runs before the navigation and the landing URL is vetted again
/// after it: Chromium follows redirects on its own, so a redirect into a
/// private host does get requested, but nothing is extracted from it.
fn with_rendered_page<T>(
    state: &BrowserState,
    url: &Url,
    extract: impl FnOnce(&Page, &Url) -> Result<T, ScrapeError>,
) -> Result<T, ScrapeError> {
    let host = url.host_str().unwrap_or_default();
    assert_public_host(host, url.port_or_known_default().unwrap_or(443))?;

    let browser = state.browser().map_err(ScrapeError::new)?;
    let page = open_page(&browser).map_err(ScrapeError::new)?;

    let result = (|| -> Result<T, ScrapeError> {
        navigate(
            &page,
            url.as_str(),
            GotoOptions::default()
                .wait_until("domcontentloaded")
                .timeout(BROWSER_TIMEOUT_MS),
        )
        .map_err(|error| {
            if error.timed_out {
                ScrapeError::new(format!(
                    "Navigation timed out after {}ms: {url}",
                    BROWSER_TIMEOUT_MS as u64
                ))
            } else {
                ScrapeError::new(error.message)
            }
        })?;

        std::thread::sleep(PAGE_SETTLE);

        // The landing page is only now known: redirects happen inside
        // Chromium. The request itself has already been issued, but vetting
        // here keeps a private page's content from being extracted and
        // returned to the caller.
        let final_url = Url::parse(&page.url())
            .map_err(|_| ScrapeError::new(format!("Could not read the final URL of {url}")))?;
        assert_public_landing(&final_url)?;

        extract(&page, &final_url)
    })();

    let _ = page.close(Default::default());
    result
}

/// Renders the page in the shared Chromium and dumps its DOM. The article
/// extractor runs afterwards in Rust, so nothing is extracted in-page.
fn fetch_rendered_html(state: &BrowserState, url: &Url) -> Result<FetchedHtml, ScrapeError> {
    with_rendered_page(state, url, |page, final_url| {
        let html = page
            .evaluate(
                "(() => document.documentElement.outerHTML)()",
                None,
                ActionOptions::default(),
            )
            .map_err(|error| {
                ScrapeError::new(format!("Could not read the rendered page: {error}"))
            })?
            .as_str()
            .map(str::to_string)
            .ok_or_else(|| ScrapeError::new("Could not read the rendered page: empty document"))?;

        Ok(FetchedHtml {
            html,
            final_url: final_url.clone(),
        })
    })
}

/// Resolves the metadata image of a parsed article to an absolute http(s)
/// URL. `readabilityrs` hands the value over verbatim, so relative paths
/// (`/img/cover.jpg`) are joined against the final URL of the page.
fn absolute_image_url(raw: Option<String>, base_url: &Url) -> Option<String> {
    let trimmed = raw?.trim().to_string();
    if trimmed.is_empty() {
        return None;
    }

    let resolved = base_url
        .join(&trimmed)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https"))?;

    Some(resolved.to_string())
}

/// Runs Readability on the HTML and returns markdown. Returns `None` when the
/// engine produced nothing usable (SPA skeletons, empty pages).
///
/// `readabilityrs` keeps `<pre>` blocks that other ports drop on modern docs
/// platforms, and its markdown output is CommonMark without raw HTML.
fn extract_html(html: &str, url: &Url) -> Option<ExtractedArticle> {
    let options = readabilityrs::ReadabilityOptions::builder()
        .output_markdown(true)
        .build();
    let article = readabilityrs::Readability::new(html, Some(url.as_str()), Some(options))
        .ok()?
        .parse()?;

    let content = article.markdown_content?.trim().to_string();
    if content.is_empty() {
        return None;
    }

    let title = article.title.unwrap_or_default().trim().to_string();

    Some(ExtractedArticle {
        title: if title.is_empty() { None } else { Some(title) },
        content,
        image: absolute_image_url(article.image, url),
    })
}

/// Anchors of the page, optionally scoped to elements matching a CSS container
/// selector. The browser already resolved every `href`, so no relative-URL
/// handling is needed here. The description prefers the visible text and falls
/// back to the anchor's own labels and a nested image alt.
const COLLECT_LINKS_JS: &str = r##"(containerSelector) => {
    const collapse = (value) => (value ?? '').replace(/\s+/g, ' ').trim();
    const toLink = (a) => {
        const text = collapse(a.innerText);
        const label = collapse(a.getAttribute('title')) || collapse(a.getAttribute('aria-label'));
        const alt = collapse(a.querySelector('img[alt]')?.alt);
        return { url: a.href, description: text || label || alt };
    };

    if (containerSelector === null) {
        return { links: Array.from(document.querySelectorAll('a[href]')).map(toLink) };
    }

    let roots;
    try {
        roots = Array.from(document.querySelectorAll(containerSelector));
    } catch (error) {
        return { error: `Invalid container selector "${containerSelector}": ${error.message}` };
    }
    if (roots.length === 0) {
        return { error: `Container selector matched no elements: ${containerSelector}` };
    }

    const anchors = [];
    for (const root of roots) {
        if (root.matches('a[href]')) anchors.push(root);
        anchors.push(...root.querySelectorAll('a[href]'));
    }
    return { links: anchors.map(toLink) };
}"##;

#[derive(Deserialize)]
struct CollectedLinks {
    links: Option<Vec<RawLink>>,
    error: Option<String>,
}

/// Host comparison for "same domain": `www.` is the only prefix treated as
/// equivalent, so `example.com` and `www.example.com` match while
/// `blog.example.com` does not.
fn same_domain(left: &Url, right: &Url) -> bool {
    fn strip_www(host: &str) -> &str {
        host.strip_prefix("www.").unwrap_or(host)
    }

    match (left.host_str(), right.host_str()) {
        (Some(left), Some(right)) => strip_www(left).eq_ignore_ascii_case(strip_www(right)),
        _ => false,
    }
}

/// Keeps http(s) links (optionally only same-domain), drops fragments,
/// self-links and repeated URLs (first occurrence wins) and normalizes an
/// empty description to `None`.
fn filter_links(raw: Vec<RawLink>, final_url: &Url, same_domain_only: bool) -> Vec<ExtractedLink> {
    let mut page = final_url.clone();
    page.set_fragment(None);

    let mut seen = HashSet::new();
    let mut links = Vec::new();

    for link in raw {
        let Ok(mut parsed) = Url::parse(&link.url) else {
            continue;
        };
        if !matches!(parsed.scheme(), "http" | "https") {
            continue;
        }
        parsed.set_fragment(None);

        if parsed == page || (same_domain_only && !same_domain(&parsed, final_url)) {
            continue;
        }

        let url = parsed.to_string();
        if !seen.insert(url.clone()) {
            continue;
        }

        let description = link.description.trim();
        links.push(ExtractedLink {
            url,
            description: (!description.is_empty()).then(|| description.to_string()),
        });
    }

    links
}

/// The whole extraction: render in Chromium, run Readability on the DOM, keep
/// the result only when it looks like real content.
fn resolve_article(state: &BrowserState, url: &Url) -> Result<ExtractedArticle, ScrapeError> {
    let fetched = fetch_rendered_html(state, url)?;
    let article = extract_html(&fetched.html, &fetched.final_url)
        .ok_or_else(|| ScrapeError::extraction_empty(&fetched.final_url))?;

    if article.is_confident() {
        Ok(article)
    } else {
        Err(ScrapeError::extraction_empty(&fetched.final_url))
    }
}

/// The whole link extraction: render in Chromium, collect the anchors in-page
/// (optionally scoped to a CSS container selector), then filter and dedupe
/// them in Rust.
fn resolve_links(
    state: &BrowserState,
    url: &Url,
    same_domain_only: bool,
    container_selector: Option<&str>,
) -> Result<Vec<ExtractedLink>, ScrapeError> {
    with_rendered_page(state, url, |page, final_url| {
        let arg = match container_selector {
            Some(selector) => serde_json::Value::String(selector.to_string()),
            None => serde_json::Value::Null,
        };
        let value = page
            .evaluate(COLLECT_LINKS_JS, Some(&arg), ActionOptions::default())
            .map_err(|error| ScrapeError::new(format!("Link collection failed: {error}")))?;

        let collected: CollectedLinks = serde_json::from_value(value)
            .map_err(|error| ScrapeError::new(format!("Unexpected link list shape: {error}")))?;
        if let Some(error) = collected.error {
            return Err(ScrapeError::new(error));
        }

        Ok(filter_links(
            collected.links.unwrap_or_default(),
            final_url,
            same_domain_only,
        ))
    })
}

/// Extracts the body (markdown) and title of a web page.
#[tauri::command]
pub async fn extract_web_article(
    state: tauri::State<'_, BrowserState>,
    url: String,
) -> Result<ExtractedArticle, String> {
    let state = state.inner().clone();

    // The browser render and the extractor are blocking APIs: keep them off
    // the async runtime, like the YouTube commands.
    tauri::async_runtime::spawn_blocking(move || {
        let parsed = require_public_url(&url).map_err(|error| error.message)?;
        resolve_article(&state, &parsed).map_err(|error| error.message)
    })
    .await
    .map_err(|error| format!("Article extraction task failed: {error}"))?
}

/// Extracts the links of a web page, with a description when the page provides
/// one. Restricts to the same domain by default; `same_domain: Some(false)`
/// returns links from any host. `container_selector` limits collection to the
/// anchors inside elements matching a CSS selector (e.g. `#main`, `.content`).
#[tauri::command]
pub async fn extract_web_links(
    state: tauri::State<'_, BrowserState>,
    url: String,
    same_domain: Option<bool>,
    container_selector: Option<String>,
) -> Result<Vec<ExtractedLink>, String> {
    let state = state.inner().clone();
    let same_domain_only = same_domain.unwrap_or(true);
    let container_selector = container_selector
        .map(|selector| selector.trim().to_string())
        .filter(|selector| !selector.is_empty());

    tauri::async_runtime::spawn_blocking(move || {
        let parsed = require_public_url(&url).map_err(|error| error.message)?;
        resolve_links(
            &state,
            &parsed,
            same_domain_only,
            container_selector.as_deref(),
        )
        .map_err(|error| error.message)
    })
    .await
    .map_err(|error| format!("Link extraction task failed: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn private(address: &str) -> bool {
        is_private_ip(address.parse().expect("test address"))
    }

    #[test]
    fn private_ipv4_ranges_are_rejected() {
        for address in [
            "0.0.0.0",
            "0.1.2.3",
            "10.0.0.1",
            "10.255.255.255",
            "127.0.0.1",
            "127.255.255.255",
            "100.64.0.1",
            "100.127.255.255",
            "169.254.169.254",
            "172.16.0.1",
            "172.31.255.255",
            "192.168.0.1",
        ] {
            assert!(private(address), "{address} should be private");
        }
    }

    #[test]
    fn public_ipv4_ranges_are_allowed() {
        for address in [
            "1.1.1.1",
            "8.8.8.8",
            "100.63.255.255",
            "100.128.0.0",
            "172.15.255.255",
            "172.32.0.0",
            "192.169.0.1",
            "169.253.0.1",
        ] {
            assert!(!private(address), "{address} should be public");
        }
    }

    #[test]
    fn private_ipv6_ranges_are_rejected() {
        for address in ["::", "::1", "fc00::1", "fd12:3456::1", "fe80::1", "febf::1"] {
            assert!(private(address), "{address} should be private");
        }
    }

    #[test]
    fn public_ipv6_ranges_are_allowed() {
        for address in ["2001:4860:4860::8888", "2a00:1450:4001::200e", "fec0::1"] {
            assert!(!private(address), "{address} should be public");
        }
    }

    #[test]
    fn ipv4_mapped_ipv6_inherits_the_ipv4_rules() {
        assert!(private("::ffff:192.168.0.1"));
        assert!(private("::ffff:127.0.0.1"));
        assert!(!private("::ffff:8.8.8.8"));
    }

    #[test]
    fn require_public_url_accepts_http_and_https() {
        assert_eq!(
            require_public_url(" https://example.com/post ")
                .expect("valid url")
                .as_str(),
            "https://example.com/post"
        );
        assert!(require_public_url("http://example.com").is_ok());
    }

    #[test]
    fn require_public_url_rejects_unsupported_input() {
        assert!(require_public_url("").is_err());
        assert!(require_public_url("not a url").is_err());
        assert!(require_public_url("/relative/path").is_err());
        assert!(require_public_url("file:///etc/passwd").is_err());
        assert!(require_public_url("ftp://example.com").is_err());
        assert!(require_public_url("https://user:pass@example.com").is_err());
    }

    #[test]
    fn browser_landing_on_a_private_host_is_refused() {
        for raw in [
            "http://127.0.0.1:8080/admin",
            "http://192.168.1.5/router",
            "http://169.254.169.254/latest/meta-data/",
            "http://[::1]:9222/",
        ] {
            let url = Url::parse(raw).expect("url");
            assert!(
                // The private refusal, not a DNS miss: both are errors here, so
                // the guard's reason is what the test pins down.
                matches!(assert_public_landing(&url), Err(error)
                    if error.message.contains("SSRF protection")),
                "{raw} should be refused as private"
            );
        }

        // Public host as an IP literal: a hostname would need a live DNS
        // lookup (`assert_public_host` resolves), and the suite stays offline.
        let url = Url::parse("https://1.1.1.1/post").expect("url");
        assert!(assert_public_landing(&url).is_ok());
    }

    #[test]
    fn browser_landing_without_a_host_fails_closed() {
        let url = Url::parse("about:blank").expect("url");
        assert!(assert_public_landing(&url).is_err());
    }

    #[test]
    fn extracts_title_and_markdown_from_html() {
        let html = r#"<html><head>
            <title>Example Post</title>
            <meta property="og:image" content="/img/cover.jpg">
        </head><body>
            <nav>Menu</nav>
            <article>
                <h1>Example Post</h1>
                <p>First paragraph of the article body, long enough to be kept by the extractor.</p>
                <p>Second paragraph continues the article with more content.</p>
            </article>
            <footer>Footer</footer>
        </body></html>"#;
        let url = Url::parse("https://example.com/post").unwrap();

        let article = extract_html(html, &url).expect("extraction");

        assert_eq!(article.title.as_deref(), Some("Example Post"));
        assert!(article.content.contains("First paragraph"));
        assert!(
            !article.content.contains("<p>"),
            "expected markdown, got HTML"
        );
        assert_eq!(
            article.image.as_deref(),
            Some("https://example.com/img/cover.jpg")
        );
    }

    #[test]
    fn metadata_image_without_og_is_none() {
        let html = r#"<html><head><title>Example Post</title></head><body>
            <article>
                <p>First paragraph of the article body, long enough to be kept by the extractor.</p>
                <p>Second paragraph continues the article with more content.</p>
            </article>
        </body></html>"#;
        let url = Url::parse("https://example.com/post").unwrap();

        let article = extract_html(html, &url).expect("extraction");

        assert_eq!(article.image, None);
    }

    #[test]
    fn absolute_image_urls_are_resolved_against_the_final_url() {
        let base = Url::parse("https://example.com/blog/post").unwrap();

        // A relative path joins against the page.
        assert_eq!(
            absolute_image_url(Some("/img/cover.jpg".to_string()), &base).as_deref(),
            Some("https://example.com/img/cover.jpg")
        );
        // An absolute URL is kept as-is.
        assert_eq!(
            absolute_image_url(Some("https://cdn.example.com/x.png".to_string()), &base).as_deref(),
            Some("https://cdn.example.com/x.png")
        );
        // Whitespace, empty and missing values resolve to nothing.
        assert_eq!(absolute_image_url(Some("   ".to_string()), &base), None);
        assert_eq!(absolute_image_url(None, &base), None);
        // Non-http(s) schemes (data:, javascript:) are refused.
        assert_eq!(
            absolute_image_url(Some("data:image/png;base64,AAAA".to_string()), &base),
            None
        );
    }

    fn raw(url: &str, description: &str) -> RawLink {
        RawLink {
            url: url.to_string(),
            description: description.to_string(),
        }
    }

    fn base() -> Url {
        Url::parse("https://example.com/post").expect("url")
    }

    #[test]
    fn filter_links_keeps_only_the_page_host() {
        let links = filter_links(
            vec![
                raw("https://example.com/related", "Related"),
                raw("https://blog.example.com/post", "Subdomain"),
                raw("https://other.com/post", "Other host"),
            ],
            &base(),
            true,
        );

        assert_eq!(
            links,
            vec![ExtractedLink {
                url: "https://example.com/related".to_string(),
                description: Some("Related".to_string())
            }]
        );
    }

    #[test]
    fn filter_links_can_keep_other_domains() {
        let links = filter_links(
            vec![
                raw("https://example.com/related", "Related"),
                raw("https://blog.example.com/post", "Subdomain"),
                raw("https://other.com/post", "Other host"),
            ],
            &base(),
            false,
        );

        assert_eq!(
            links.iter().map(|link| link.url.as_str()).collect::<Vec<_>>(),
            vec![
                "https://example.com/related",
                "https://blog.example.com/post",
                "https://other.com/post"
            ]
        );
    }

    #[test]
    fn filter_links_treats_www_as_the_same_host() {
        let from_bare = filter_links(
            vec![raw("https://www.example.com/related", "Related")],
            &base(),
            true,
        );
        assert_eq!(from_bare.len(), 1);

        let www_page = Url::parse("https://www.example.com/post").expect("url");
        let from_www = filter_links(
            vec![raw("https://example.com/related", "Related")],
            &www_page,
            true,
        );
        assert_eq!(from_www.len(), 1);
    }

    #[test]
    fn filter_links_drops_non_http_schemes() {
        let links = filter_links(
            vec![
                raw("mailto:someone@example.com", "Mail"),
                raw("javascript:void(0)", "Script"),
                raw("tel:+123", "Phone"),
            ],
            &base(),
            true,
        );

        assert!(links.is_empty());
    }

    #[test]
    fn filter_links_strips_fragments_and_dedupes_keeping_the_first() {
        let links = filter_links(
            vec![
                raw("https://example.com/related#section", "First"),
                raw("https://example.com/related", "Second"),
                raw("https://example.com/related#other", "Third"),
            ],
            &base(),
            true,
        );

        assert_eq!(
            links,
            vec![ExtractedLink {
                url: "https://example.com/related".to_string(),
                description: Some("First".to_string())
            }]
        );
    }

    #[test]
    fn filter_links_drops_the_page_itself() {
        let links = filter_links(
            vec![raw("https://example.com/post#top", "Self")],
            &base(),
            true,
        );

        assert!(links.is_empty());
    }

    #[test]
    fn filter_links_normalizes_an_empty_description() {
        let links = filter_links(
            vec![
                raw("https://example.com/related", "   "),
                raw("https://example.com/other", ""),
            ],
            &base(),
            true,
        );

        assert_eq!(links.len(), 2);
        assert!(links.iter().all(|link| link.description.is_none()));
    }

    #[test]
    fn filter_links_skips_unparseable_urls() {
        let links = filter_links(vec![raw("not a url", "Nope")], &base(), true);

        assert!(links.is_empty());
    }

    // Live checks. Ignored because they need network; run by hand with
    //   cargo test --manifest-path src-tauri/Cargo.toml --lib live_ -- --ignored
    #[test]
    #[ignore = "needs network access"]
    fn live_extracts_a_real_article() {
        let state = BrowserState::default();
        let url = require_public_url("https://en.wikipedia.org/wiki/Rust_(programming_language)")
            .expect("url");

        let article = resolve_article(&state, &url).expect("extraction");

        assert!(article.content.len() > MIN_CONTENT_CHARS);
        assert!(article
            .title
            .as_deref()
            .unwrap_or_default()
            .contains("Rust"));
    }

    #[test]
    #[ignore = "needs network access"]
    fn live_extracts_links_from_a_real_page() {
        let state = BrowserState::default();
        let url = require_public_url("https://en.wikipedia.org/wiki/Rust_(programming_language)")
            .expect("url");

        let links = resolve_links(&state, &url, true, None).expect("link extraction");

        assert!(!links.is_empty());
        assert!(links
            .iter()
            .all(|link| link.url.starts_with("https://en.wikipedia.org/")));
        state.close_browser();
    }

    // A/B harness against the Node scraper service: writes one markdown file
    // per URL so the two engines can be diffed.
    //
    //   printf '%s\n' URL1 URL2 > /tmp/opencode/ab-urls.txt
    //   cargo test --manifest-path src-tauri/Cargo.toml --lib ab_export -- --ignored --nocapture
    #[test]
    #[ignore = "manual A/B harness (reads /tmp/opencode/ab-urls.txt)"]
    fn ab_export_extractions() {
        let list = match std::fs::read_to_string("/tmp/opencode/ab-urls.txt") {
            Ok(list) => list,
            Err(error) => {
                println!("skipping A/B: {error}");
                return;
            }
        };

        let out_dir = std::path::Path::new("/tmp/opencode/ab-rust");
        std::fs::create_dir_all(out_dir).expect("create output dir");
        let state = BrowserState::default();

        for (index, line) in list
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty() && !line.starts_with('#'))
            .enumerate()
        {
            match require_public_url(line).and_then(|url| resolve_article(&state, &url)) {
                Ok(article) => {
                    let body = format!(
                        "# {}\n\n{}",
                        article.title.unwrap_or_default(),
                        article.content
                    );
                    std::fs::write(out_dir.join(format!("{index:02}.md")), body)
                        .expect("write extraction");
                    println!("[{index}] ok {line}");
                }
                Err(error) => println!("[{index}] FAIL {line}: {}", error.message),
            }
        }

        state.close_browser();
    }
}

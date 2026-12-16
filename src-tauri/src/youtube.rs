use quick_xml::events::Event;
use quick_xml::Reader;
use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use url::Url;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CaptionEntry {
    pub caption: String,
    pub start_time: f64,
    pub end_time: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Chapter {
    pub title: String,
    pub start_time: f64,
    pub end_time: Option<f64>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct YouTubeTranscript {
    pub captions: Vec<CaptionEntry>,
    pub chapters: Vec<Chapter>,
}

fn strip_fmt_param(base_url: &str) -> String {
    if let Ok(mut url) = Url::parse(base_url) {
        let pairs: Vec<(String, String)> = url
            .query_pairs()
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();

        let mut serializer = url::form_urlencoded::Serializer::new(String::new());
        for (key, value) in pairs {
            if key != "fmt" {
                serializer.append_pair(&key, &value);
            }
        }

        let new_query = serializer.finish();
        if new_query.is_empty() {
            url.set_query(None);
        } else {
            url.set_query(Some(&new_query));
        }

        return url.to_string();
    }

    base_url.to_string()
}

const PLAYER_URL: &str = "https://www.youtube.com/youtubei/v1/player";
const ANDROID_UA: &str = "com.google.android.youtube/20.10.38";

fn is_playable(player_data: &Value) -> bool {
    player_data
        .pointer("/playabilityStatus/status")
        .and_then(Value::as_str)
        .map(|status| status == "OK")
        .unwrap_or(false)
}

async fn post_player(id: &str, key: Option<&str>) -> Result<Value, String> {
    let client = Client::new();
    let url = match key {
        Some(key) => format!("{}?key={}", PLAYER_URL, key),
        None => PLAYER_URL.to_string(),
    };

    client
        .post(&url)
        .header("Content-Type", "application/json")
        .header("User-Agent", ANDROID_UA)
        .json(&json!({
            "context": {
                "client": {
                    "clientName": "ANDROID",
                    "clientVersion": "20.10.38"
                }
            },
            "videoId": id
        }))
        .send()
        .await
        .map_err(|e| format!("Failed to fetch player data: {}", e))?
        .json::<Value>()
        .await
        .map_err(|e| format!("Failed to parse player data: {}", e))
}

async fn fetch_player_data_with_key(id: &str) -> Result<Value, String> {
    let client = Client::new();
    let video_url = format!("https://www.youtube.com/watch?v={}", id);

    let html = client
		.get(&video_url)
		.header(
			"User-Agent",
			"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
		)
		.send()
		.await
		.map_err(|e| format!("Failed to fetch video page: {}", e))?
		.text()
		.await
		.map_err(|e| format!("Failed to read video page HTML: {}", e))?;

    let api_key_re = Regex::new(r#"INNERTUBE_API_KEY\":\"([^\"]+)\""#)
        .map_err(|e| format!("Failed to build API key regex: {}", e))?;
    let api_key = api_key_re
        .captures(&html)
        .and_then(|caps| caps.get(1).map(|m| m.as_str().to_string()))
        .ok_or_else(|| "INNERTUBE_API_KEY not found".to_string())?;

    post_player(id, Some(&api_key)).await
}

// The keyless InnerTube call is undocumented (the `key` parameter used to be
// required and is ignored today): it is the fast path, and the watch-page
// fetch only runs when it is refused or the video is not playable.
async fn fetch_player_data(id: &str) -> Result<Value, String> {
    let player_data = post_player(id, None).await?;
    if !is_playable(&player_data) {
        return Err(format!(
            "Keyless player not playable: {:?}",
            player_data.pointer("/playabilityStatus/status")
        ));
    }
    Ok(player_data)
}

async fn fetch_caption_entries(
    player_data: &Value,
    language: &str,
) -> Result<Vec<CaptionEntry>, String> {
    let client = Client::new();

    let tracks = player_data
        .pointer("/captions/playerCaptionsTracklistRenderer/captionTracks")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "No captions found".to_string())?;

    let track = tracks
        .iter()
        .find(|t| t.get("languageCode").and_then(|v| v.as_str()) == Some(language))
        .ok_or_else(|| format!("No captions for language: {}", language))?;

    let base_url = track
        .get("baseUrl")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Caption track baseUrl missing".to_string())?;

    let transcript_url = strip_fmt_param(base_url);
    let xml = client
        .get(&transcript_url)
        .send()
        .await
        .map_err(|e| format!("Failed to fetch transcript XML: {}", e))?
        .text()
        .await
        .map_err(|e| format!("Failed to read transcript XML: {}", e))?;

    let mut reader = Reader::from_str(&xml);
    reader.trim_text(true);

    let mut buf = Vec::new();
    let mut entries: Vec<CaptionEntry> = Vec::new();
    let mut current_start: Option<f64> = None;
    let mut current_dur: Option<f64> = None;
    let mut current_text = String::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) if e.name().as_ref() == b"text" => {
                current_start = None;
                current_dur = None;
                current_text.clear();

                for attr in e.attributes().flatten() {
                    let key = attr.key.as_ref();
                    let value = attr
                        .unescape_value()
                        .map_err(|e| format!("Failed to unescape attribute: {}", e))?
                        .to_string();

                    if key == b"start" {
                        current_start = value.parse::<f64>().ok();
                    } else if key == b"dur" {
                        current_dur = value.parse::<f64>().ok();
                    }
                }
            }
            Ok(Event::Text(e)) => {
                current_text = e
                    .unescape()
                    .map_err(|e| format!("Failed to unescape text: {}", e))?
                    .to_string();
            }
            Ok(Event::CData(e)) => {
                current_text = String::from_utf8_lossy(e.as_ref()).to_string();
            }
            Ok(Event::End(e)) if e.name().as_ref() == b"text" => {
                if let (Some(start), Some(dur)) = (current_start, current_dur) {
                    entries.push(CaptionEntry {
                        caption: current_text.clone(),
                        start_time: start,
                        end_time: start + dur,
                    });
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("Failed to parse transcript XML: {}", e)),
            _ => {}
        }

        buf.clear();
    }

    Ok(entries)
}

fn parse_timestamp(value: &str) -> Option<f64> {
    let parts: Vec<u64> = value
        .split(':')
        .map(|part| part.parse::<u64>().ok())
        .collect::<Option<Vec<_>>>()?;

    match parts.as_slice() {
        [minutes, seconds] if *seconds < 60 => Some(*minutes as f64 * 60.0 + *seconds as f64),
        [hours, minutes, seconds] if *minutes < 60 && *seconds < 60 => {
            Some(*hours as f64 * 3600.0 + *minutes as f64 * 60.0 + *seconds as f64)
        }
        _ => None,
    }
}

fn chapters_from_markers(markers: Vec<(String, f64)>, duration_secs: Option<f64>) -> Vec<Chapter> {
    if markers.len() < 3 || markers[0].1 != 0.0 {
        return Vec::new();
    }
    if markers.windows(2).any(|pair| pair[1].1 <= pair[0].1) {
        return Vec::new();
    }

    let starts: Vec<f64> = markers.iter().map(|(_, start)| *start).collect();

    markers
        .into_iter()
        .enumerate()
        .map(|(index, (title, start))| {
            let end = starts
                .get(index + 1)
                .copied()
                .or_else(|| duration_secs.filter(|duration| *duration > start));

            Chapter {
                title,
                start_time: start,
                end_time: end,
            }
        })
        .collect()
}

fn parse_chapters(description: &str, duration_secs: Option<f64>) -> Vec<Chapter> {
    let re = match Regex::new(r"(?m)^\s*((?:\d{1,2}:)?\d{1,2}:\d{2})\s*[-–—:.]?[ \t]*(.+?)\s*$")
    {
        Ok(re) => re,
        Err(_) => return Vec::new(),
    };

    let mut markers: Vec<(String, f64)> = Vec::new();
    for caps in re.captures_iter(description) {
        let Some(start) = parse_timestamp(&caps[1]) else {
            continue;
        };
        let title = caps[2].trim().to_string();
        if !title.is_empty() {
            markers.push((title, start));
        }
    }

    chapters_from_markers(markers, duration_secs)
}

fn chapter_title(chapter: &Value) -> Option<String> {
    let title = chapter.pointer("/chapterRenderer/title")?;
    if let Some(text) = title.as_str() {
        return Some(text.to_string());
    }
    if let Some(text) = title.get("simpleText").and_then(Value::as_str) {
        return Some(text.to_string());
    }

    let runs = title.get("runs")?.as_array()?;
    let text: String = runs
        .iter()
        .filter_map(|run| run.get("text").and_then(Value::as_str))
        .collect();

    if text.trim().is_empty() {
        None
    } else {
        Some(text)
    }
}

fn video_duration(player_data: &Value) -> Option<f64> {
    let value = player_data.pointer("/videoDetails/lengthSeconds")?;
    value
        .as_str()
        .and_then(|seconds| seconds.parse::<f64>().ok())
        .or_else(|| value.as_f64())
}

fn extract_chapters(player_data: &Value) -> Vec<Chapter> {
    let duration = video_duration(player_data);

    if let Some(markers) = player_data
        .pointer(
            "/playerOverlays/playerOverlayRenderer/decoratedPlayerBarRenderer/\
             decoratedPlayerBarRenderer/playerBar/multiMarkersPlayerBarRenderer/markersMap",
        )
        .and_then(Value::as_array)
    {
        let chapters: Vec<(String, f64)> = markers
            .iter()
            .find(|marker| {
                marker.get("key").and_then(Value::as_str) == Some("DESCRIPTION_CHAPTERS")
            })
            .and_then(|marker| marker.pointer("/value/chapters"))
            .and_then(Value::as_array)
            .map(|chapters| {
                chapters
                    .iter()
                    .filter_map(|chapter| {
                        let title = chapter_title(chapter)?;
                        let start = chapter
                            .pointer("/chapterRenderer/timeRangeStartMillis")?
                            .as_f64()?
                            / 1000.0;
                        Some((title, start))
                    })
                    .collect()
            })
            .unwrap_or_default();

        let chapters = chapters_from_markers(chapters, duration);
        if !chapters.is_empty() {
            return chapters;
        }
    }

    let description = player_data
        .pointer("/videoDetails/shortDescription")
        .and_then(Value::as_str)
        .unwrap_or("");

    parse_chapters(description, duration)
}

async fn fetch_transcript(id: &str) -> Result<YouTubeTranscript, String> {
    let player_data = fetch_player_data(id).await?;
    let chapters = extract_chapters(&player_data);

    // A missing caption track is not a chapter failure: both lists travel in
    // the same response so the caller can still use the video metadata.
    let captions = match fetch_caption_entries(&player_data, "en").await {
        Ok(entries) => entries,
        Err(_) => fetch_caption_entries(&player_data, "es")
            .await
            .unwrap_or_default(),
    };

    Ok(YouTubeTranscript { captions, chapters })
}

#[tauri::command]
pub async fn get_youtube_transcript_timed(
    app: AppHandle,
    id: String,
    _language: Option<String>,
) -> Result<YouTubeTranscript, String> {
    app.emit(
        "flow-status",
        json!({"key": "transcript", "status": "Extracting timed transcript", "data": null}),
    )
    .map_err(|e| format!("Failed to emit flow-status event: {}", e))?;

    let transcript = fetch_transcript(&id).await?;

    app.emit(
        "flow-status",
        json!({"key": "transcript", "status": "done", "data": null}),
    )
    .map_err(|e| format!("Failed to emit flow-status event: {}", e))?;

    Ok(transcript)
}

#[tauri::command]
pub async fn get_youtube_transcript_timed_text(
    app: AppHandle,
    id: String,
    _language: Option<String>,
) -> Result<String, String> {
    app.emit(
        "flow-status",
        json!({"key": "transcript", "status": "Extracting transcript", "data": null}),
    )
    .map_err(|e| format!("Failed to emit flow-status event: {}", e))?;

    let transcript = fetch_transcript(&id).await?;
    let transcript_text = transcript
        .captions
        .iter()
        .map(|entry| entry.caption.trim())
        .filter(|text| !text.is_empty())
        .collect::<Vec<&str>>()
        .join(" ");

    app.emit(
        "flow-status",
        json!({"key": "transcript", "status": "done", "data": null}),
    )
    .map_err(|e| format!("Failed to emit flow-status event: {}", e))?;

    Ok(transcript_text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_fmt_from_caption_url() {
        assert_eq!(
            strip_fmt_param("https://example.com/timedtext?lang=en&fmt=srv3&v=abc"),
            "https://example.com/timedtext?lang=en&v=abc"
        );
    }

    #[test]
    fn parses_chapter_lines_from_description() {
        let description =
            "Some intro text\n\n0:00 - Intro\n01:07 Series preview\n1:02:03 - Outro\nMeet at 3:00\n";
        let chapters = parse_chapters(description, Some(3723.0));

        assert_eq!(chapters.len(), 3);
        assert_eq!(chapters[0].title, "Intro");
        assert_eq!(chapters[0].start_time, 0.0);
        assert_eq!(chapters[0].end_time, Some(67.0));
        assert_eq!(chapters[1].title, "Series preview");
        assert_eq!(chapters[1].start_time, 67.0);
        assert_eq!(chapters[2].title, "Outro");
        assert_eq!(chapters[2].start_time, 3723.0);
        assert_eq!(chapters[2].end_time, None);
    }

    #[test]
    fn rejects_invalid_chapter_lists() {
        assert!(parse_chapters("1:07 A\n2:00 B\n3:00 C", None).is_empty());
        assert!(parse_chapters("0:00 A\n1:00 B", None).is_empty());
        assert!(parse_chapters("0:00 A\n2:00 B\n1:00 C", None).is_empty());
        assert!(parse_chapters("no chapters here", None).is_empty());
    }

    #[test]
    fn extracts_chapters_from_player_markers() {
        let player = json!({
            "playerOverlays": {
                "playerOverlayRenderer": {
                    "decoratedPlayerBarRenderer": {
                        "decoratedPlayerBarRenderer": {
                            "playerBar": {
                                "multiMarkersPlayerBarRenderer": {
                                    "markersMap": [
                                        { "key": "HEATMAP", "value": {} },
                                        {
                                            "key": "DESCRIPTION_CHAPTERS",
                                            "value": {
                                                "chapters": [
                                                    { "chapterRenderer": { "title": { "runs": [{ "text": "A" }] }, "timeRangeStartMillis": 0 } },
                                                    { "chapterRenderer": { "title": { "simpleText": "B" }, "timeRangeStartMillis": 1000 } },
                                                    { "chapterRenderer": { "title": { "simpleText": "C" }, "timeRangeStartMillis": 2000 } }
                                                ]
                                            }
                                        }
                                    ]
                                }
                            }
                        }
                    }
                }
            },
            "videoDetails": {
                "lengthSeconds": "3",
                "shortDescription": "0:00 Ignored\n1:00 Ignored\n2:00 Ignored"
            }
        });

        let chapters = extract_chapters(&player);
        let titles: Vec<&str> = chapters
            .iter()
            .map(|chapter| chapter.title.as_str())
            .collect();

        assert_eq!(titles, ["A", "B", "C"]);
        assert_eq!(chapters[1].start_time, 1.0);
        assert_eq!(chapters[2].end_time, Some(3.0));
    }

    #[test]
    fn falls_back_to_description_without_duration() {
        let player = json!({
            "videoDetails": { "shortDescription": "0:00 A\n0:10 B\n0:20 C" }
        });

        let chapters = extract_chapters(&player);

        assert_eq!(chapters.len(), 3);
        assert_eq!(chapters[2].end_time, None);
    }

    #[test]
    fn playability_gate_accepts_only_ok() {
        assert!(is_playable(
            &json!({ "playabilityStatus": { "status": "OK" } })
        ));
        assert!(!is_playable(&json!({
            "playabilityStatus": { "status": "LOGIN_REQUIRED" }
        })));
        assert!(!is_playable(&json!({})));
    }

    // Live check. Ignored because it needs network; run by hand with
    //   cargo test --manifest-path src-tauri/Cargo.toml --lib live_ -- --ignored
    #[test]
    #[ignore = "needs network access"]
    fn live_player_works_without_api_key() {
        let player = tokio::runtime::Runtime::new()
            .expect("runtime")
            .block_on(fetch_player_data("aircAruvnKk"))
            .expect("player data");

        assert!(is_playable(&player));
        assert!(player.pointer("/videoDetails/lengthSeconds").is_some());
    }
}

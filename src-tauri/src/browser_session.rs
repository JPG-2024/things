//! Manual sign-in to a site through the shared Chromium profile.
//!
//! The scrapers launch Chromium with the app profile (`browser_profile`), so a
//! session created in a visible window survives later headless launches.
//! Nothing here reads cookies or the profile: the signed-in state is decided by
//! a site-specific DOM probe, exactly as a user would see it.

use std::time::{Duration, Instant};

use rustwright::{ActionOptions, GotoOptions, Page};

use crate::browser::{
    navigate, open_page, wait_for_selector, BrowserState, POLL_INTERVAL, SELECTOR_TIMEOUT,
};

/// How long the visible login window waits for the probe to pass.
const LOGIN_TIMEOUT: Duration = Duration::from_secs(600);
/// The avatar renders after the page shell: a single read would be a false
/// "signed out", so the probe is polled for a short budget.
const STATUS_PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const LOGIN_WINDOW_CLOSED: &str = "Login window closed before the session was established";

pub struct LoginSite {
    pub id: &'static str,
    /// Label for the UI.
    pub name: &'static str,
    pub login_url: &'static str,
    /// JS evaluated in the domain: `true` when there is a session.
    pub signed_in_probe: &'static str,
}

pub const LOGIN_SITES: &[LoginSite] = &[LoginSite {
    id: "youtube",
    name: "YouTube",
    login_url: "https://www.youtube.com/",
    signed_in_probe: "(() => document.querySelector('#avatar-btn') !== null)()",
}];

pub fn site_by_id(id: &str) -> Option<&'static LoginSite> {
    LOGIN_SITES.iter().find(|site| site.id == id)
}

fn probe(page: &Page, probe: &str) -> Result<bool, String> {
    let value = page
        .evaluate(probe, None, ActionOptions::default())
        .map_err(|error| format!("Session probe failed: {error}"))?;

    Ok(value.as_bool().unwrap_or(false))
}

fn login_sync(state: &BrowserState, site: &LoginSite) -> Result<(), String> {
    let _guard = state.begin_login()?;
    log::info!(target: "capture", "[Browser] waiting for {} sign-in", site.name);
    let browser = state.browser_headful()?;

    let result = (|| -> Result<(), String> {
        let page = open_page(&browser)?;
        navigate(
            &page,
            site.login_url,
            GotoOptions::default().wait_until("domcontentloaded"),
        )
        .map_err(|error| error.message)?;

        let deadline = Instant::now() + LOGIN_TIMEOUT;
        loop {
            if !browser.is_connected() {
                return Err(LOGIN_WINDOW_CLOSED.to_string());
            }

            match probe(&page, site.signed_in_probe) {
                Ok(true) => {
                    log::info!(target: "capture", "[Browser] {} session established", site.name);
                    return Ok(());
                }
                Ok(false) => {}
                Err(error) => {
                    // The probe fails once the window is gone: report the
                    // user action, not a page error.
                    return Err(if browser.is_connected() {
                        error
                    } else {
                        LOGIN_WINDOW_CLOSED.to_string()
                    });
                }
            }

            if Instant::now() >= deadline {
                return Err(format!(
                    "Login timed out after {} minutes",
                    LOGIN_TIMEOUT.as_secs() / 60
                ));
            }

            std::thread::sleep(POLL_INTERVAL);
        }
    })();

    // Release the profile so the next scrape relaunches headless.
    state.close_browser();
    result
}

fn status_sync(state: &BrowserState, site: &LoginSite) -> Result<bool, String> {
    let browser = state.browser()?;
    let page = open_page(&browser)?;

    let result = (|| -> Result<bool, String> {
        navigate(
            &page,
            site.login_url,
            GotoOptions::default().wait_until("domcontentloaded"),
        )
        .map_err(|error| error.message)?;

        // Best effort: the probe loop below covers a shell that mounts late.
        let _ = wait_for_selector(&page, "#content", SELECTOR_TIMEOUT);

        let deadline = Instant::now() + STATUS_PROBE_TIMEOUT;
        loop {
            if probe(&page, site.signed_in_probe)? {
                return Ok(true);
            }
            if Instant::now() >= deadline {
                return Ok(false);
            }
            std::thread::sleep(POLL_INTERVAL);
        }
    })();

    let _ = page.close(Default::default());
    result
}

/// Opens a visible Chromium on the app profile and closes it once the user is
/// signed in (or the budget runs out).
#[tauri::command]
pub async fn web_login(
    state: tauri::State<'_, BrowserState>,
    site_id: String,
) -> Result<(), String> {
    let site = site_by_id(&site_id).ok_or_else(|| format!("Unknown login site \"{site_id}\""))?;
    let state = state.inner().clone();

    tauri::async_runtime::spawn_blocking(move || login_sync(&state, site))
        .await
        .map_err(|error| format!("Login task failed: {error}"))?
}

/// Whether the shared profile holds a session for `site_id`. On demand: the
/// caller runs it when the settings section opens, not on a poller.
#[tauri::command]
pub async fn web_session_status(
    state: tauri::State<'_, BrowserState>,
    site_id: String,
) -> Result<bool, String> {
    let site = site_by_id(&site_id).ok_or_else(|| format!("Unknown login site \"{site_id}\""))?;
    let state = state.inner().clone();

    tauri::async_runtime::spawn_blocking(move || status_sync(&state, site))
        .await
        .map_err(|error| format!("Session status task failed: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_site_is_reachable_by_id() {
        for site in LOGIN_SITES {
            assert_eq!(site_by_id(site.id).map(|found| found.id), Some(site.id));
        }
        assert!(site_by_id("unknown").is_none());
    }
}

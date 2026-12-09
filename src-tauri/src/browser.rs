//! Shared Chromium slot for the scrapers.
//!
//! Both the YouTube scraper and the web-article extractor drive the same
//! in-process Chromium (`rustwright`). One browser per process: the engine is
//! expensive to start and a second instance wastes hundreds of MB, so every
//! command shares this slot.
//!
//! `rustwright` is synchronous and busy for seconds at a time; callers run it
//! inside `spawn_blocking`. This module only owns the lazily launched browser
//! plus the navigation helpers both scrapers share.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rustwright::{chromium, ActionOptions, Browser, GotoOptions, LaunchOptions, Page};

/// Polling interval of the DOM waits.
pub(crate) const POLL_INTERVAL: Duration = Duration::from_millis(150);
/// Selector budget for the main content shell.
pub(crate) const SELECTOR_TIMEOUT: Duration = Duration::from_secs(15);

/// Realistic viewport: headless starts at 800x600, a classic bot tell.
const VIEWPORT_WIDTH: u32 = 1920;
const VIEWPORT_HEIGHT: u32 = 1080;

/// Lazily launched Chromium shared by every scrape command.
#[derive(Clone, Default)]
pub struct BrowserState {
    inner: Arc<BrowserSlot>,
}

#[derive(Default)]
struct BrowserSlot {
    browser: Mutex<Option<Browser>>,
    executable_path: Mutex<Option<String>>,
    profile_dir: Mutex<Option<String>>,
    login_in_progress: AtomicBool,
}

/// Why a navigation failed. Callers map it to their own error vocabulary
/// (`timed_out` lets the article extractor report a browser timeout).
pub struct NavigateError {
    pub message: String,
    pub timed_out: bool,
}

/// Clears the login guard on drop, including on error or panic paths.
pub struct LoginGuard<'a> {
    state: &'a BrowserState,
}

impl Drop for LoginGuard<'_> {
    fn drop(&mut self) {
        self.state
            .inner
            .login_in_progress
            .store(false, Ordering::SeqCst);
    }
}

impl BrowserState {
    /// Chromium path the next launch will use, if one was configured.
    pub fn executable_path(&self) -> Option<String> {
        self.inner
            .executable_path
            .lock()
            .ok()
            .and_then(|path| path.clone())
    }

    /// Stores the Chromium path the next launch should use. A running browser
    /// keeps the old binary, so it is closed when the path actually changes.
    pub fn set_executable_path(&self, path: Option<String>) -> Result<(), String> {
        let normalized = normalize_optional(path);

        let changed = {
            let mut current = self
                .inner
                .executable_path
                .lock()
                .map_err(|_| "browser state poisoned".to_string())?;
            let changed = *current != normalized;
            *current = normalized;
            changed
        };

        if changed {
            self.close_browser();
        }

        Ok(())
    }

    /// Profile directory the next launch will use, if one was configured.
    pub fn profile_dir(&self) -> Option<String> {
        self.inner
            .profile_dir
            .lock()
            .ok()
            .and_then(|dir| dir.clone())
    }

    /// Stores the Chromium profile directory. The profile is a live SQLite
    /// database: two browsers on it would corrupt it, so a change closes the
    /// running browser.
    pub fn set_profile_dir(&self, dir: Option<String>) -> Result<(), String> {
        let normalized = normalize_optional(dir);

        let changed = {
            let mut current = self
                .inner
                .profile_dir
                .lock()
                .map_err(|_| "browser state poisoned".to_string())?;
            let changed = *current != normalized;
            *current = normalized;
            changed
        };

        if changed {
            self.close_browser();
        }

        Ok(())
    }

    /// Returns the shared browser, launching it on first use or after a crash.
    pub fn browser(&self) -> Result<Browser, String> {
        let mut slot = self
            .inner
            .browser
            .lock()
            .map_err(|_| "browser state poisoned".to_string())?;

        // Checked under the lock: a login that starts meanwhile waits for it
        // and closes whatever was launched, so the profile never gets two
        // browsers.
        if self.inner.login_in_progress.load(Ordering::SeqCst) {
            return Err(
                "A browser login window is open; scraping resumes when it closes.".to_string(),
            );
        }

        if let Some(browser) = slot.as_ref() {
            if browser.is_connected() {
                return Ok(browser.clone());
            }
        }

        let browser = self.launch(true)?;
        *slot = Some(browser.clone());
        Ok(browser)
    }

    /// Launches (or relaunches) the shared browser with a visible window, so
    /// the user can sign in by hand. The only caller is the login command: it
    /// must be able to replace a headless browser on the same profile.
    pub fn browser_headful(&self) -> Result<Browser, String> {
        let mut slot = self
            .inner
            .browser
            .lock()
            .map_err(|_| "browser state poisoned".to_string())?;

        if let Some(browser) = slot.take() {
            let _ = browser.close();
        }

        let browser = self.launch(false)?;
        *slot = Some(browser.clone());
        Ok(browser)
    }

    /// Claims the single login slot. Fails while another login is running.
    pub fn begin_login(&self) -> Result<LoginGuard<'_>, String> {
        if self.inner.login_in_progress.swap(true, Ordering::SeqCst) {
            return Err("A browser login is already in progress.".to_string());
        }
        Ok(LoginGuard { state: self })
    }

    fn launch(&self, headless: bool) -> Result<Browser, String> {
        let options = LaunchOptions {
            headless: Some(headless),
            chromium_sandbox: false,
            executable_path: self.executable_path(),
            user_data_dir: self.profile_dir(),
            args: vec!["--no-sandbox".into(), "--disable-dev-shm-usage".into()],
            ..LaunchOptions::default()
        };

        chromium().launch(options).map_err(|error| {
            format!(
                "Chromium launch failed: {error}. Install Chromium/Chrome or set its path in Settings → Scraping."
            )
        })
    }

    /// Whether a Chromium binary is available to launch (configured path or
    /// system discovery). Never launches anything.
    pub fn is_available(&self) -> bool {
        match self.executable_path() {
            Some(path) => std::path::Path::new(&path).is_file(),
            None => chromium().executable_path().is_some(),
        }
    }

    /// Closes the browser this app launched, if any. Safe to call on exit.
    pub fn close_browser(&self) {
        if let Ok(mut slot) = self.inner.browser.lock() {
            if let Some(browser) = slot.take() {
                let _ = browser.close();
            }
        }
    }
}

fn normalize_optional(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

pub fn open_page(browser: &Browser) -> Result<Page, String> {
    let page = browser
        .new_page()
        .map_err(|error| format!("Could not open a browser page: {error}"))?;
    // Best effort: the default 800x600 headless viewport is a bot tell.
    let _ = page.set_viewport_size(VIEWPORT_WIDTH, VIEWPORT_HEIGHT);
    Ok(page)
}

/// Waits for `selector` by polling the DOM. `rustwright` has no
/// `waitForSelector`, and a Rust-side loop keeps the timeout semantics of the
/// original service (a fixed budget, polled every [`POLL_INTERVAL`]).
pub(crate) fn wait_for_selector(
    page: &Page,
    selector: &str,
    timeout: Duration,
) -> Result<(), String> {
    let probe = format!(
        "(() => document.querySelector({}) !== null)()",
        serde_json::to_string(selector).map_err(|error| error.to_string())?
    );
    let deadline = Instant::now() + timeout;

    loop {
        let found = page
            .evaluate(&probe, None, ActionOptions::default())
            .map_err(|error| format!("Selector probe for \"{selector}\" failed: {error}"))?;

        if found.as_bool().unwrap_or(false) {
            return Ok(());
        }

        if Instant::now() >= deadline {
            return Err(format!(
                "Timeout {}ms exceeded waiting for \"{selector}\"",
                timeout.as_millis()
            ));
        }

        std::thread::sleep(POLL_INTERVAL);
    }
}

/// Navigates and fails on an HTTP error status, exactly like the scraper
/// service did (`>= 400` is a failure even when Chromium rendered the page).
pub fn navigate(page: &Page, url: &str, options: GotoOptions) -> Result<(), NavigateError> {
    let response = page.goto(url, options).map_err(|error| {
        let timed_out = matches!(error, rustwright::Error::Timeout(_));
        NavigateError {
            message: if timed_out {
                format!("Navigation timed out: {url}")
            } else {
                format!("Navigation failed for {url}: {error}")
            },
            timed_out,
        }
    })?;

    // rustwright returns the response metadata: only the status matters here.
    if let Some(status) = response.get("status").and_then(|value| value.as_u64()) {
        if status >= 400 {
            return Err(NavigateError {
                message: format!("Navigation failed with status {status} for {url}"),
                timed_out: false,
            });
        }
    }

    Ok(())
}

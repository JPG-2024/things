//! Global shortcut port.
//!
//! The OS-global shortcuts are the only thing here that is platform specific,
//! so they live behind the [`GlobalShortcutBackend`] port. Only the Wayland
//! portal adapter (`wayland_portal`, Linux) is implemented for now; other
//! platforms fall back to [`NoopBackend`] so the crate still builds everywhere.
//!
//! On Linux/Wayland the shortcut keys are assigned by the user through the
//! `org.freedesktop.portal.GlobalShortcuts` dialog, which is why the port takes
//! *preferred* triggers and treats `unregister` as best effort. Both shortcuts
//! share one portal session and one dialog.
//!
//! The flow is intentionally split in two modes so the desktop dialog only
//! appears when the user asks for it:
//!
//! - [`GlobalShortcutMode::Probe`] looks for already-bound shortcuts and starts
//!   listening if there are any. It never shows a dialog.
//! - [`GlobalShortcutMode::Bind`] binds the shortcuts when they are missing,
//!   which is the only path that can show the desktop confirmation dialog.

#[cfg(target_os = "linux")]
mod wayland_portal;

use std::collections::HashMap;
use std::sync::Mutex;

use futures::channel::oneshot;
use tauri::{AppHandle, Emitter};

/// Logical id of the clipboard shortcut.
pub const CLIPBOARD_SHORTCUT_ID: &str = "clipboard";
/// Preferred trigger, per the XDG Shortcuts Specification.
pub const CLIPBOARD_SHORTCUT_TRIGGER: &str = "SUPER+ALT+Down";
/// User-readable description shown in the portal dialog.
pub const CLIPBOARD_SHORTCUT_DESCRIPTION: &str = "Read clipboard content";
/// Tauri event emitted on each clipboard shortcut activation.
pub const GLOBAL_CLIPBOARD_TRIGGER_EVENT: &str = "global-clipboard-trigger";

/// Logical id of the one-shot capture shortcut.
pub const CAPTURE_ONLY_SHORTCUT_ID: &str = "capture-only";
/// Preferred trigger for the one-shot capture.
pub const CAPTURE_ONLY_SHORTCUT_TRIGGER: &str = "SUPER+ALT+Up";
pub const CAPTURE_ONLY_SHORTCUT_DESCRIPTION: &str = "Capture links from the clipboard";
/// Tauri event emitted on each capture shortcut activation.
pub const GLOBAL_CAPTURE_ONLY_TRIGGER_EVENT: &str = "global-capture-only-trigger";

/// One shortcut owned by the shared portal session.
#[derive(Clone, Copy, Debug)]
pub struct ShortcutSpec {
    pub id: &'static str,
    pub trigger: &'static str,
    pub description: &'static str,
}

pub const SHORTCUT_SPECS: &[ShortcutSpec] = &[
    ShortcutSpec {
        id: CLIPBOARD_SHORTCUT_ID,
        trigger: CLIPBOARD_SHORTCUT_TRIGGER,
        description: CLIPBOARD_SHORTCUT_DESCRIPTION,
    },
    ShortcutSpec {
        id: CAPTURE_ONLY_SHORTCUT_ID,
        trigger: CAPTURE_ONLY_SHORTCUT_TRIGGER,
        description: CAPTURE_ONLY_SHORTCUT_DESCRIPTION,
    },
];

/// Callback invoked on each shortcut activation, with its logical id.
pub type ActivatedHandler = Box<dyn Fn(&str) + Send + Sync>;

/// How the shortcut session should behave.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GlobalShortcutMode {
    /// Only reuse already-bound shortcuts. Never opens a dialog.
    Probe,
    /// Bind missing shortcuts. May open the confirmation dialog.
    Bind,
}

#[allow(dead_code)]
#[derive(Debug)]
pub enum GlobalShortcutError {
    /// No backend is available on this platform.
    Unsupported,
    /// The backend failed (portal unavailable, user cancelled, ...).
    Backend(String),
}

impl std::fmt::Display for GlobalShortcutError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unsupported => write!(f, "global shortcuts are not supported on this platform"),
            Self::Backend(message) => write!(f, "{message}"),
        }
    }
}

impl std::error::Error for GlobalShortcutError {}

/// Resolves with the bound triggers by logical id when the shortcuts are bound
/// and activations are being listened to. `None` values mean unbound.
pub type RegisterResult = oneshot::Receiver<Result<HashMap<String, String>, GlobalShortcutError>>;

/// Port: register global shortcuts and deliver activations to a callback.
///
/// Backends differ a lot between platforms (the Wayland portal assigns keys
/// through a user dialog and cannot unbind), so this is the lowest common shape.
pub trait GlobalShortcutBackend: Send + Sync {
    fn register(
        &self,
        mode: GlobalShortcutMode,
        specs: &[ShortcutSpec],
        on_activated: ActivatedHandler,
    ) -> Result<RegisterResult, GlobalShortcutError>;

    /// Best effort. The Wayland portal does not allow unbinding.
    #[allow(dead_code)]
    fn unregister(&self, id: &str) -> Result<(), GlobalShortcutError>;
}

/// Triggers reported by the desktop, cached once the session owns the portal
/// binding. Later probe/register calls read this instead of spawning a second
/// session, and the UI can display the real keys even after a rebind.
#[derive(Default)]
pub struct GlobalShortcutState {
    triggers: Mutex<Option<HashMap<String, String>>>,
}

impl GlobalShortcutState {
    pub fn is_registered(&self) -> bool {
        self.triggers
            .lock()
            .map(|triggers| triggers.is_some())
            .unwrap_or(false)
    }

    pub fn mark_registered(&self, triggers: HashMap<String, String>) {
        if let Ok(mut current) = self.triggers.lock() {
            *current = Some(triggers);
        }
    }

    pub fn all_triggers(&self) -> HashMap<String, String> {
        self.triggers
            .lock()
            .ok()
            .and_then(|triggers| triggers.clone())
            .unwrap_or_default()
    }
}

/// Probes or binds both shortcuts for the current platform.
pub async fn request(
    app: AppHandle,
    mode: GlobalShortcutMode,
) -> Result<HashMap<String, String>, GlobalShortcutError> {
    // The portal app id must be a valid reverse-DNS id matching an installed
    // `<identifier>.desktop` file. Deriving it from the Tauri identifier keeps
    // it in sync with `tauri.conf.json`.
    let app_id = app.config().identifier.clone();

    let on_activated: ActivatedHandler = Box::new(move |shortcut_id: &str| {
        let event = match shortcut_id {
            CAPTURE_ONLY_SHORTCUT_ID => GLOBAL_CAPTURE_ONLY_TRIGGER_EVENT,
            _ => GLOBAL_CLIPBOARD_TRIGGER_EVENT,
        };
        if let Err(error) = app.emit(event, ()) {
            log::error!(target: "ui", "[global-shortcut] failed to emit activation event: {error}");
        }
    });

    let backend = create_backend(app_id);
    let receiver = backend.register(mode, SHORTCUT_SPECS, on_activated)?;

    match receiver.await {
        Ok(result) => result,
        Err(_) => Err(GlobalShortcutError::Backend(
            "shortcut session ended before reporting a result".to_string(),
        )),
    }
}

#[cfg(target_os = "linux")]
fn create_backend(app_id: String) -> Box<dyn GlobalShortcutBackend> {
    Box::new(wayland_portal::WaylandPortalBackend::new(app_id))
}

#[cfg(not(target_os = "linux"))]
fn create_backend(_app_id: String) -> Box<dyn GlobalShortcutBackend> {
    Box::new(NoopBackend)
}

/// Placeholder backend for platforms that are not wired up yet.
#[cfg(not(target_os = "linux"))]
struct NoopBackend;

#[cfg(not(target_os = "linux"))]
impl GlobalShortcutBackend for NoopBackend {
    fn register(
        &self,
        _mode: GlobalShortcutMode,
        _specs: &[ShortcutSpec],
        _on_activated: ActivatedHandler,
    ) -> Result<RegisterResult, GlobalShortcutError> {
        Err(GlobalShortcutError::Unsupported)
    }

    fn unregister(&self, _id: &str) -> Result<(), GlobalShortcutError> {
        Err(GlobalShortcutError::Unsupported)
    }
}

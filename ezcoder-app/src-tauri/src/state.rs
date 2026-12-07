//! Tauri-managed shared state: the daemon handle, window↔session map, restore targets.

use crate::*;

/// The single shared Node daemon process. Every window's `AgentSession` lives
/// inside this one process as an in-process object, addressed by a session id
/// (see `Windows`). Replaces the old one-sidecar-process-per-window model: one
/// Node runtime + one module graph for all windows, instead of N.
#[derive(Default)]
pub(crate) struct Daemon {
    /// The daemon child process (process-group leader). `None` until spawned.
    pub(crate) child: Mutex<Option<Child>>,
    /// The daemon's HTTP port, learned from its `GG_APP_LISTENING` handshake.
    /// `None` until ready; reset to `None` across a crash-respawn.
    pub(crate) port: Mutex<Option<u16>>,
    /// Consecutive short-lived crashes. A daemon that stays up for the stable
    /// window resets this budget; repeated crashes hit a circuit breaker.
    pub(crate) respawn_attempts: Mutex<u32>,
    /// Why the daemon is down for good (spawn failure or crash circuit breaker).
    /// Session starts fail fast with this instead of waiting for a port that
    /// will never arrive; `retry_window_session` clears it and respawns.
    pub(crate) failure: Mutex<Option<String>>,
    /// The latest `GG_APP_FATAL` reason. A single crash is retried silently;
    /// this only surfaces if the crash loop exhausts its respawn budget.
    pub(crate) last_fatal: Mutex<Option<String>>,
    /// Per-launch bearer token the daemon requires as `x-ez-token` on every
    /// request. Generated here, handed to the daemon via GG_APP_TOKEN, and
    /// attached by the shared reqwest client's default headers — without it
    /// any local process could drive the agent through the loopback port.
    pub(crate) token: String,
    /// Set when the daemon is the persistent Play service (attached or
    /// launched detached): its pid. Never in `child`, never killed on quit.
    pub(crate) service_pid: Mutex<Option<i32>>,
    /// Set at startup when a compatible Play service was already running.
    pub(crate) attach: Mutex<Option<play_service::ServiceInfo>>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum WorkspaceMode {
    Chat,
    Motion,
    #[default]
    #[serde(other)]
    Code,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ChatAgent {
    Therapist,
    Research,
    #[default]
    #[serde(other)]
    General,
}

/// Windows shown at once. A grid never exceeds this many cells, so each tile
/// stays above the `min_inner_size(480, 360)` floor even on a laptop display.
/// Anything beyond it goes to the next page (see `CurrentPage`).
pub(crate) const PAGE_SIZE: usize = 6;

/// One window's session inside the shared daemon. The routing fields mirror
/// session creation so workspace restore and crash recovery preserve the agent.
#[derive(Default, Clone)]
pub(crate) struct WindowSession {
    pub(crate) session_id: Option<String>,
    pub(crate) mode: WorkspaceMode,
    pub(crate) chat_agent: ChatAgent,
    pub(crate) cwd: Option<PathBuf>,
    pub(crate) session_path: Option<String>,
    /// User-defined label for this app window. None uses the project directory.
    pub(crate) custom_title: Option<String>,
    pub(crate) target: Option<SessionTarget>,
    pub(crate) generation: u64,
    /// Why the current generation's session start failed. `sidecar_port`
    /// reports it so the webview shows the real cause instead of timing out.
    pub(crate) start_error: Option<String>,
    pub(crate) gemini_activity: GeminiActivity,
}

#[derive(Default, Clone)]
pub(crate) struct GeminiActivity {
    submitting: Option<String>,
    busy: bool,
}

impl GeminiActivity {
    pub(crate) fn start(&mut self, id: String) -> bool {
        if self.running() {
            return false;
        }
        self.submitting = Some(id);
        true
    }

    pub(crate) fn finish(&mut self, id: Option<&str>) {
        if self.submitting.as_deref() == id {
            self.submitting = None;
        }
    }

    pub(crate) fn observe(&mut self, busy: bool, id: Option<&str>) {
        self.busy = busy;
        if !busy {
            self.finish(id);
        }
    }

    pub(crate) fn running(&self) -> bool {
        self.busy || self.submitting.is_some()
    }
}

/// Per-window session registry, keyed by window label.
#[derive(Default)]
pub(crate) struct Windows {
    pub(crate) map: Mutex<HashMap<String, WindowSession>>,
    pub(crate) next_generation: AtomicU64,
    pub(crate) next_gemini_prompt: AtomicU64,
}

/// The page currently on screen (1-based). Every other page's windows are
/// hidden. Rust owns this; the webview is told via `window_pages`.
///
/// Read it through `current_page`, never directly: the stored value can point
/// past the last page after windows close, and every "is this window on
/// screen?" decision in the app is derived from this number rather than from
/// `is_visible()`.
pub(crate) struct CurrentPage(pub(crate) Mutex<u8>);

impl Default for CurrentPage {
    fn default() -> Self {
        Self(Mutex::new(1))
    }
}

/// The SSE bridge's HTTP client. Kept apart from the shared `reqwest::Client`,
/// which bounds every request it sends: the event stream is long-lived by design.
pub(crate) struct EventStreamClient(pub(crate) reqwest::Client);

/// True once the app has begun quitting. Set on `ExitRequested` so the cascade
/// of per-window `Destroyed` events during shutdown does NOT prune the workspace
/// snapshot — the last full snapshot is what we restore next launch.
#[derive(Default)]
pub(crate) struct AppExiting(pub(crate) AtomicBool);

impl AppExiting {
    /// Mark the quit; true only for the first caller, so the quit work runs
    /// once whichever exit event arrives first.
    pub(crate) fn begin(&self) -> bool {
        !self.0.swap(true, std::sync::atomic::Ordering::SeqCst)
    }
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub(crate) enum SessionTarget {
    GeminiSubscription {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        launch: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        record: Option<String>,
    },
}

impl SessionTarget {
    pub(crate) fn has_record(&self) -> bool {
        matches!(
            self,
            Self::GeminiSubscription {
                launch: None,
                record: Some(_)
            }
        )
    }

    pub(crate) fn pending_handoff(&self) -> bool {
        matches!(
            self,
            Self::GeminiSubscription {
                launch: Some(_),
                ..
            }
        )
    }
}

/// One window's active target (mode, cwd, and optional session), returned by
/// `window_restore_target` so the webview can recover without showing Home.
#[derive(Clone, serde::Serialize)]
pub(crate) struct RestoreEntry {
    pub(crate) mode: WorkspaceMode,
    #[serde(rename = "chatAgent")]
    pub(crate) chat_agent: ChatAgent,
    pub(crate) cwd: String,
    #[serde(rename = "sessionPath")]
    pub(crate) session_path: Option<String>,
    #[serde(
        skip_serializing_if = "Option::is_none",
        serialize_with = "serialize_window_target"
    )]
    pub(crate) target: Option<SessionTarget>,
    #[serde(rename = "customTitle")]
    pub(crate) custom_title: Option<String>,
}

fn serialize_window_target<S: serde::Serializer>(
    target: &Option<SessionTarget>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    use serde::Serialize;
    if target.as_ref().is_some_and(SessionTarget::pending_handoff) {
        Some(SessionTarget::GeminiSubscription {
            launch: None,
            record: None,
        })
        .serialize(serializer)
    } else {
        target.serialize(serializer)
    }
}

#[derive(serde::Serialize)]
pub(crate) struct DroppedPathInfo {
    pub(crate) path: String,
    #[serde(rename = "isDir")]
    pub(crate) is_dir: bool,
}

/// OS-level permission status shown in the Settings modal's "Grant
/// Permissions" row. Only macOS has anything to grant today (Full Disk
/// Access — needed because the subagent tool spawns a fresh `eznode` process
/// per call, which re-triggers macOS's per-folder privacy prompts under
/// Desktop/Documents/Downloads/iCloud). Windows/Linux report
/// `applicable: false` so the webview hides the row entirely instead of
/// showing a badge for a permission that doesn't exist there.
#[derive(serde::Serialize)]
pub(crate) struct PermissionsStatus {
    pub(crate) applicable: bool,
    pub(crate) granted: bool,
}

/// Per-window active workspace targets. An entry exists only after the user has
/// chosen a workspace (or when one was restored at boot). Targets stay available
/// for the lifetime of the window so a WebKit content-process reload can recover
/// the same workspace instead of falling back to Home.
#[derive(Default)]
pub(crate) struct RestoreTargets {
    pub(crate) map: Mutex<HashMap<String, RestoreEntry>>,
}

pub(crate) fn register_restore_target(
    targets: &mut HashMap<String, RestoreEntry>,
    label: String,
    entry: RestoreEntry,
) {
    targets.insert(label, entry);
}

pub(crate) fn restore_target(
    targets: &HashMap<String, RestoreEntry>,
    label: &str,
) -> Option<RestoreEntry> {
    targets.get(label).cloned()
}

pub(crate) fn remove_restore_target(
    targets: &mut HashMap<String, RestoreEntry>,
    label: &str,
) -> Option<RestoreEntry> {
    targets.remove(label)
}

/// The label of the currently-focused window, updated on `Focused` window
/// events. `broadcast_window_order` reads this so every window knows which one
/// is active (and `focus_window_by_offset` cycles from here).
#[derive(Default)]
pub(crate) struct FocusedWindow(pub(crate) Mutex<Option<String>>);

/// Debounce token for `Moved` window events: the `Instant` of the last move.
/// Only the deferred task whose captured `Instant` still matches the stored one
/// fires the broadcast — earlier moves are superseded.
#[derive(Default)]
pub(crate) struct MoveDebounce(pub(crate) Mutex<Option<std::time::Instant>>);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gemini_stays_protected_until_its_own_prompt_settles() {
        let mut activity = super::GeminiActivity::default();
        assert!(activity.start("2".into()));
        activity.observe(false, Some("1"));
        assert!(activity.running());
        assert!(!activity.start("3".into()));
        activity.observe(true, Some("2"));
        assert!(activity.running());
        activity.observe(false, Some("2"));
        assert!(!activity.running());
        assert!(activity.start("3".into()));
        activity.finish(Some("3"));
        assert!(!activity.running());
    }

    #[test]
    fn the_quit_work_runs_once_whichever_exit_event_comes_first() {
        let exiting = AppExiting::default();
        assert!(exiting.begin());
        assert!(!exiting.begin());
        assert!(exiting.0.load(std::sync::atomic::Ordering::SeqCst));
    }
}

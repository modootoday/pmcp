use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const DEDUP_WINDOW: Duration = Duration::from_millis(100);
const WORKING_EXPIRY: Duration = Duration::from_secs(30);

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum HookPhase {
    #[default]
    Unknown,
    Idle,
    Working,
    Waiting,
}

impl HookPhase {
    pub fn status(self) -> Option<&'static str> {
        match self {
            Self::Unknown => None,
            Self::Idle => Some("idle"),
            Self::Working => Some("busy"),
            Self::Waiting => Some("dialog"),
        }
    }
}

#[derive(Default, Debug, Clone)]
pub struct HookMeta {
    pub tool: Option<String>,
    pub tool_call_id: Option<String>,
    pub harness: Option<String>,
    pub fully_idle: Option<bool>,
}

// Authoritative runtime lifecycle signals ranked above terminal scraping.
#[derive(Default, Debug)]
pub struct Signals {
    pub seq: u64,
    pub hooks_live: bool,
    pub phase: HookPhase,
    pub phase_since_ms: u64,
    pub active_tool: Option<String>,
    pub waiting_reason: Option<String>,
    pub subagents_active: u32,
    pub harness: Option<String>,
    pub last_event_at: Option<Instant>,
    pub hook_end: Option<(u64, String)>,
    pub channel_end: Option<(u64, String, Option<String>)>,
    pub permission: Option<(u64, String)>,
    // The runtime's own session id as its hooks report it: the conversation the TUI shows.
    pub runtime_session: Option<String>,
    // Project session state directory reported by hooks, used to remove stale records on exit.
    pub state_dir: Option<String>,
    last_dedup: Option<(String, Option<String>, Option<String>, Instant)>,
}

pub type Shared = Arc<Mutex<Signals>>;

pub const KINDS: [&str; 10] = [
    "session_start",
    "turn_start",
    "tool_start",
    "tool_end",
    "waiting",
    "permission",
    "turn_end",
    "subagent_start",
    "subagent_stop",
    "session_end",
];

impl Signals {
    // The phase the hooks vouch for, or None when the screen decides. A turn cut short sends no
    // turn_end, so a working phase with a quiet screen and no event for a while has expired.
    pub fn trusted_phase(&self, screen_quiet: bool) -> Option<HookPhase> {
        if !self.hooks_live || self.phase == HookPhase::Unknown {
            return None;
        }
        let silent = self
            .last_event_at
            .is_none_or(|at| at.elapsed() >= WORKING_EXPIRY);
        let expired = self.phase == HookPhase::Working
            && self.subagents_active == 0
            && screen_quiet
            && silent;
        (!expired).then_some(self.phase)
    }

    fn next(&mut self) -> u64 {
        self.seq += 1;
        self.seq
    }

    #[cfg(test)]
    pub fn hook(
        &mut self,
        kind: &str,
        message: Option<String>,
        session: Option<String>,
        state_dir: Option<String>,
    ) -> u64 {
        self.hook_event(kind, message, session, state_dir, HookMeta::default())
    }

    pub fn hook_event(
        &mut self,
        kind: &str,
        message: Option<String>,
        session: Option<String>,
        state_dir: Option<String>,
        meta: HookMeta,
    ) -> u64 {
        self.hooks_live = true;
        if session.is_some() {
            self.runtime_session = session;
        }
        // Pin the first reported state_dir so later socket events cannot redirect cleanup.
        if self.state_dir.is_none() && state_dir.is_some() {
            self.state_dir = state_dir;
        }
        if meta.harness.is_some() {
            self.harness = meta.harness.clone();
        }
        let dedup_id = meta.tool_call_id.clone().or_else(|| meta.tool.clone());
        if let Some((prev_kind, prev_id, prev_msg, at)) = &self.last_dedup
            && prev_kind == kind
            && *prev_id == dedup_id
            && *prev_msg == message
            && at.elapsed() < DEDUP_WINDOW
        {
            return self.seq;
        }
        self.last_dedup = Some((kind.to_string(), dedup_id, message.clone(), Instant::now()));

        let seq = self.next();
        self.last_event_at = Some(Instant::now());
        let prev_phase = self.phase;
        match kind {
            "session_start" => {
                self.phase = HookPhase::Idle;
                self.active_tool = None;
                self.waiting_reason = None;
                self.subagents_active = 0;
            }
            "turn_start" => {
                self.phase = HookPhase::Working;
                self.waiting_reason = None;
            }
            "tool_start" => {
                self.phase = HookPhase::Working;
                self.active_tool = meta
                    .tool
                    .filter(|s| !s.is_empty())
                    .or_else(|| message.filter(|s| !s.is_empty()));
                self.waiting_reason = None;
            }
            "tool_end" => {
                self.phase = HookPhase::Working;
                self.active_tool = None;
                self.waiting_reason = None;
            }
            "permission" | "waiting" => {
                self.phase = HookPhase::Waiting;
                self.waiting_reason = message
                    .clone()
                    .filter(|m| !m.is_empty())
                    .or_else(|| Some(kind.to_string()));
                self.permission = Some((seq, message.unwrap_or_default()));
            }
            "turn_end" => {
                if meta.fully_idle == Some(false) {
                    self.phase = HookPhase::Working;
                } else {
                    self.phase = HookPhase::Idle;
                    self.active_tool = None;
                    self.waiting_reason = None;
                    self.hook_end = Some((seq, message.unwrap_or_default()));
                }
            }
            "subagent_start" => {
                self.subagents_active = self.subagents_active.saturating_add(1);
                if matches!(self.phase, HookPhase::Unknown | HookPhase::Idle) {
                    self.phase = HookPhase::Working;
                }
            }
            "subagent_stop" => {
                self.subagents_active = self.subagents_active.saturating_sub(1);
            }
            "session_end" => {
                self.phase = HookPhase::Idle;
                self.active_tool = None;
                self.waiting_reason = None;
                self.subagents_active = 0;
            }
            _ => {}
        }
        if self.phase != prev_phase || self.phase_since_ms == 0 {
            self.phase_since_ms = now_ms();
        }
        seq
    }

    pub fn channel_end(&mut self, reply: String, stop_reason: Option<String>) {
        let seq = self.next();
        self.channel_end = Some((seq, reply, stop_reason));
        if self.phase == HookPhase::Working {
            self.phase = HookPhase::Idle;
            self.active_tool = None;
            self.phase_since_ms = now_ms();
        }
    }
}

fn valid_session_id(id: &str) -> bool {
    let len = id.len();
    (8..=64).contains(&len)
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

// Synthesize session_end cleanup on child exit for runtimes lacking a native SessionEnd hook.
// Also runs idempotently for runtimes with native SessionEnd (e.g. Claude) on the same record.
pub fn cleanup_session_record(shared: &Shared) {
    let (session, dir) = {
        let s = shared.lock().unwrap_or_else(|e| e.into_inner());
        (s.runtime_session.clone(), s.state_dir.clone())
    };
    let (Some(session), Some(dir)) = (session, dir) else {
        return;
    };
    if !valid_session_id(&session) {
        return;
    }
    let path = Path::new(&dir)
        .join("sessions")
        .join(format!("{session}.json"));
    let _ = std::fs::remove_file(path);
}

/// How a turn that started after base ended, if it has: (signal, reply, stop reason).
pub fn ended(s: &Signals, base: u64) -> Option<(&'static str, String, Option<String>)> {
    if let Some((seq, msg)) = &s.hook_end
        && *seq > base
    {
        return Some(("hook", msg.clone(), None));
    }
    match &s.channel_end {
        Some((seq, reply, stop)) if *seq > base => Some(("channel", reply.clone(), stop.clone())),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hook_end_outranks_a_channel_end_and_only_counts_after_the_turn_began() {
        let mut s = Signals::default();
        s.hook("turn_end", Some("old".into()), Some("rt-1".into()), None);
        let base = s.seq;
        assert_eq!(s.runtime_session.as_deref(), Some("rt-1"));
        assert_eq!(ended(&s, base), None);
        s.channel_end("from acp".into(), Some("end_turn".into()));
        assert_eq!(
            ended(&s, base),
            Some(("channel", "from acp".into(), Some("end_turn".into())))
        );
        s.hook("turn_end", Some("PTY-OK".into()), None, None);
        assert_eq!(ended(&s, base), Some(("hook", "PTY-OK".into(), None)));
        assert!(s.hooks_live);
        assert_eq!(s.runtime_session.as_deref(), Some("rt-1"));
    }

    #[test]
    fn cleanup_removes_valid_session_record_and_rejects_traversal() {
        let base = std::env::temp_dir().join(format!("pmcp-pty-cleanup-{}", std::process::id()));
        let sessions = base.join("sessions");
        std::fs::create_dir_all(&sessions).unwrap();
        let valid = sessions.join("session_12345678.json");
        let outside = base.join("keep.json");
        std::fs::write(&valid, "{}").unwrap();
        std::fs::write(&outside, "{}").unwrap();

        let shared: Shared = Arc::new(Mutex::new(Signals::default()));
        shared.lock().unwrap().hook(
            "session_start",
            None,
            Some("../keep".into()),
            Some(base.display().to_string()),
        );
        cleanup_session_record(&shared);
        assert!(outside.exists());

        shared.lock().unwrap().hook(
            "session_start",
            None,
            Some("session_12345678".into()),
            Some("/tmp/other-dir-ignored".into()),
        );
        cleanup_session_record(&shared);
        assert!(!valid.exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn hook_fsm_tracks_lifecycle_tools_waiting_subagents_and_dedup() {
        let mut s = Signals::default();
        s.hook("session_start", None, Some("s-1".into()), None);
        assert_eq!(s.phase, HookPhase::Idle);
        assert_eq!(s.active_tool, None);

        s.hook_event(
            "turn_start",
            None,
            None,
            None,
            HookMeta {
                harness: Some("claude".into()),
                ..Default::default()
            },
        );
        assert_eq!(s.phase, HookPhase::Working);
        assert_eq!(s.harness.as_deref(), Some("claude"));

        let seq1 = s.hook_event(
            "tool_start",
            None,
            None,
            None,
            HookMeta {
                tool: Some("Bash".into()),
                tool_call_id: Some("call-1".into()),
                ..Default::default()
            },
        );
        assert_eq!(s.active_tool.as_deref(), Some("Bash"));
        // Duplicate tool_start within 100ms is idempotent.
        let seq_dup = s.hook_event(
            "tool_start",
            None,
            None,
            None,
            HookMeta {
                tool: Some("Bash".into()),
                tool_call_id: Some("call-1".into()),
                ..Default::default()
            },
        );
        assert_eq!(seq_dup, seq1);

        s.hook("waiting", Some("permission_prompt".into()), None, None);
        assert_eq!(s.phase, HookPhase::Waiting);
        assert_eq!(s.waiting_reason.as_deref(), Some("permission_prompt"));

        s.hook("tool_end", None, None, None);
        assert_eq!(s.phase, HookPhase::Working);
        assert_eq!(s.active_tool, None);
        assert_eq!(s.waiting_reason, None);

        s.hook("subagent_start", None, None, None);
        assert_eq!(s.subagents_active, 1);
        s.hook("subagent_stop", None, None, None);
        assert_eq!(s.subagents_active, 0);

        // Antigravity continuationActive=true -> fully_idle=false keeps phase Working.
        let base = s.seq;
        s.hook_event(
            "turn_end",
            Some("partial".into()),
            None,
            None,
            HookMeta {
                fully_idle: Some(false),
                ..Default::default()
            },
        );
        assert_eq!(s.phase, HookPhase::Working);
        assert_eq!(ended(&s, base), None);

        s.hook("turn_end", Some("final".into()), None, None);
        assert_eq!(s.phase, HookPhase::Idle);
        assert_eq!(ended(&s, base), Some(("hook", "final".into(), None)));
    }

    #[test]
    fn a_working_phase_expires_once_the_screen_is_quiet_and_hooks_went_silent() {
        let mut s = Signals::default();
        assert_eq!(s.trusted_phase(true), None);
        s.hook("turn_start", None, None, None);
        assert_eq!(s.trusted_phase(true), Some(HookPhase::Working));

        s.last_event_at = Instant::now().checked_sub(WORKING_EXPIRY);
        assert_eq!(s.trusted_phase(false), Some(HookPhase::Working));
        assert_eq!(s.trusted_phase(true), None);

        s.subagents_active = 1;
        assert_eq!(s.trusted_phase(true), Some(HookPhase::Working));
    }

    #[test]
    fn a_waiting_phase_never_expires() {
        let mut s = Signals::default();
        s.hook("permission", Some("Bash".into()), None, None);
        s.last_event_at = Instant::now().checked_sub(WORKING_EXPIRY);
        assert_eq!(s.trusted_phase(true), Some(HookPhase::Waiting));
    }
}

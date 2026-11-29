use std::path::Path;
use std::sync::{Arc, Mutex};

// What the runtime itself says about its turns, ranked above the screen: pmcp's hooks inside a
// hosted runtime report turn start and end with the last assistant message, and a structured
// channel (ACP) reports its own end. A TUI need not draw a turn started elsewhere (grok's
// welcome screen did not), but its hooks still fire.
#[derive(Default, Debug)]
pub struct Signals {
    pub seq: u64,
    pub hooks_live: bool,
    pub hook_end: Option<(u64, String)>,
    pub channel_end: Option<(u64, String, Option<String>)>,
    pub permission: Option<(u64, String)>,
    // The runtime's own session id as its hooks report it: the conversation the TUI shows.
    pub runtime_session: Option<String>,
    // Project session state directory reported by hooks, used to remove stale records on exit.
    pub state_dir: Option<String>,
}

pub type Shared = Arc<Mutex<Signals>>;

pub const KINDS: [&str; 4] = ["session_start", "turn_start", "turn_end", "permission"];

impl Signals {
    fn next(&mut self) -> u64 {
        self.seq += 1;
        self.seq
    }

    pub fn hook(
        &mut self,
        kind: &str,
        message: Option<String>,
        session: Option<String>,
        state_dir: Option<String>,
    ) -> u64 {
        self.hooks_live = true;
        if session.is_some() {
            self.runtime_session = session;
        }
        // Pin the first reported state_dir so later socket events cannot redirect cleanup.
        if self.state_dir.is_none() && state_dir.is_some() {
            self.state_dir = state_dir;
        }
        let seq = self.next();
        match kind {
            "turn_end" => self.hook_end = Some((seq, message.unwrap_or_default())),
            "permission" => self.permission = Some((seq, message.unwrap_or_default())),
            _ => {}
        }
        seq
    }

    pub fn channel_end(&mut self, reply: String, stop_reason: Option<String>) {
        let seq = self.next();
        self.channel_end = Some((seq, reply, stop_reason));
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
}

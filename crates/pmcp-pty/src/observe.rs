use crate::dialog::parse_dialog;
use crate::driver_claude;
use crate::profile::{Profile, ScreenMatch};
use crate::session::Session;
use crate::signals::{HookPhase, Shared, Signals};
use crate::term::Term;
use crate::transcript::clean;
use crate::version::drift;
use serde_json::{Value, json};
use std::time::{SystemTime, UNIX_EPOCH};

const DEFAULT_LINES: usize = 20;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

pub struct Snapshot {
    pub status: &'static str,
    pub state_source: &'static str,
    pub matched: ScreenMatch,
    pub idle_ms: u64,
    pub active_tool: Option<String>,
    pub waiting_reason: Option<String>,
    pub subagents_active: u32,
}

fn is_bootstrap_dialog(name: &str) -> bool {
    name.starts_with("auth-") || name.contains("trust")
}

fn channel_status(s: &Session) -> Option<&'static str> {
    if s.profile.name != "claude" {
        return None;
    }
    let pid = s.pid?;
    let home = std::env::var("HOME").ok()?;
    match driver_claude::session_status(&home, pid)?.as_str() {
        "idle" => Some("idle"),
        "busy" | "working" | "running" | "thinking" => Some("busy"),
        "waiting" | "permission" | "dialog" => Some("dialog"),
        _ => None,
    }
}

pub fn snapshot(s: &Session, t: &mut Term) -> Snapshot {
    snapshot_with_signals(s, t, None)
}

// 3-layer status authority: (1) Hook FSM -> (2) Runtime native channel -> (3) Semantic screen.
pub fn snapshot_with_signals(s: &Session, t: &mut Term, signals: Option<&Signals>) -> Snapshot {
    let matched = s.profile.observe_typed(&t.screen_text(), &t.typed_text());
    let idle_ms = t.last_content_change.elapsed().as_millis() as u64;
    // Quiet with no input box yet is not idle: a turn waits for the box instead of refusing.
    let ready = !s.profile.composer_missing(&matched);
    let quiet = idle_ms >= s.profile.idle_ms && matched.busy.is_none() && ready;
    let hooks_live = signals.is_some_and(|sig| sig.hooks_live);
    let hook_phase = signals.map(|sig| sig.phase).unwrap_or(HookPhase::Unknown);
    let active_tool = signals.and_then(|sig| sig.active_tool.clone());
    let waiting_reason = signals.and_then(|sig| sig.waiting_reason.clone());
    let subagents_active = signals.map_or(0, |sig| sig.subagents_active);

    let (status, state_source) = if t.exit.is_some() {
        ("exited", "process")
    } else if matched.authenticating.is_some() {
        ("authenticating", "screen")
    } else if matched.dialog.as_deref().is_some_and(is_bootstrap_dialog) {
        ("dialog", "screen")
    } else if hooks_live && hook_phase != HookPhase::Unknown {
        if matched.dialog.is_some() {
            ("dialog", "hook+screen")
        } else {
            (hook_phase.status().unwrap_or("busy"), "hook")
        }
    } else if matched.dialog.is_some() {
        ("dialog", "screen")
    } else if let Some(ch) = channel_status(s) {
        (ch, "channel")
    } else if quiet {
        ("idle", "screen")
    } else if !t.ever_idle {
        ("starting", "screen")
    } else {
        ("busy", "screen")
    };

    if status == "idle" {
        t.ever_idle = true;
    }
    if t.last_status != Some(status) {
        t.last_status = Some(status);
        t.state_since = now_ms();
    }
    Snapshot {
        status,
        state_source,
        matched,
        idle_ms,
        active_tool,
        waiting_reason,
        subagents_active,
    }
}

fn tail_lines(profile: &Profile, rows: &[String], n: usize) -> Vec<String> {
    let clean_rows: Vec<String> = rows
        .iter()
        .map(|r| clean(r))
        .filter(|r| !r.is_empty() && !profile.is_chrome(r) && !crate::term::is_ambient_chrome(r))
        .collect();
    clean_rows[clean_rows.len().saturating_sub(n)..].to_vec()
}

pub fn observe_with_signals(
    s: &Session,
    instance: &str,
    lines: Option<usize>,
    signals: Option<&Shared>,
) -> Value {
    // Lock order is terminal, then signals, the same as the turn and wait loops.
    let mut t = s.settle();
    let guard = signals.map(|shared| shared.lock().unwrap_or_else(|e| e.into_inner()));
    let snap = snapshot_with_signals(s, &mut t, guard.as_deref());
    drop(guard);
    let rows = t.rows();
    let dialog = match &snap.matched.dialog {
        Some(name) => parse_dialog(&s.profile, &rows, name),
        None => Value::Null,
    };
    let (rows_n, cols_n) = t.parser.screen().size();
    let exit = t.exit.clone();
    // Detection runs after spawn; until it reports, there is nothing to compare yet.
    let warning = match &t.version {
        Some(got) => drift(s.profile.version.as_deref(), Some(got)),
        None => None,
    };
    let hooks_live = signals.is_some_and(|sig| sig.hooks_live);
    json!({
        "ok": true, "id": s.id, "name": s.name, "cwd": s.cwd, "status": snap.status,
        "state_source": snap.state_source, "hooks_live": hooks_live,
        "active_tool": snap.active_tool, "waiting_reason": snap.waiting_reason,
        "subagents_active": snap.subagents_active,
        "dialog": dialog,
        "input": s.profile.draft(&rows.join("\n"), &t.typed_text()),
        "tail_lines": tail_lines(&s.profile, &rows, lines.unwrap_or(DEFAULT_LINES)),
        "runtime": s.profile.name, "version": t.version, "profile_version": s.profile.version,
        "version_warning": warning, "version_pending": s.profile.version.is_some() && t.version.is_none(),
        "labels": s.labels,
        "pid": s.pid, "instance": instance, "alive": exit.is_none(),
        "exit_code": exit.as_ref().map(|e| e.code), "signal": exit.and_then(|e| e.signal),
        "busy": snap.matched.busy, "authenticating": snap.matched.authenticating, "idle_ms": snap.idle_ms,
        "screen_hash": t.screen_hash(), "dialog_kind": snap.matched.dialog, "state_since": t.state_since,
        "size": { "cols": cols_n.get(), "rows": rows_n.get() }, "next": t.transcript.next(),
    })
}

// The original screen and state replies, kept unchanged for existing callers; observe is the
// typed view an AI caller should use.
use crate::proto::utc_iso;
use crate::session::Session;
use crate::signals::{HookPhase, Shared};
use serde_json::{Value, json};

pub fn screen(s: &Session) -> Value {
    let t = s.term();
    let sc = t.parser.screen();
    let (rows, cols) = sc.size();
    let (crow, ccol) = sc.cursor_position();
    let lines: Vec<String> = sc
        .rows(0, cols.get())
        .map(|r| r.trim_end().to_string())
        .collect();
    json!({
        "ok": true, "rows": lines, "cursor": { "row": crow, "col": ccol }, "title": t.parser.callbacks().title,
        "size": { "cols": cols.get(), "rows": rows.get() }, "alternate_screen": sc.alternate_screen(),
        "bracketed_paste": sc.bracketed_paste(),
    })
}

pub fn state_with_signals(s: &Session, signals: Option<&Shared>) -> Value {
    let (m, idle_ms, alive) = s.observe();
    // Lock order is terminal, then signals, the same as the turn and wait loops.
    let t = s.term();
    let exit = t.exit.clone();
    let input_box_empty = match m.dialog {
        Some(_) => None,
        None => m.input_empty,
    };
    // The same quiet test as observe, so state and observe never disagree on an expired phase.
    let ready = !s.profile.composer_missing(&m);
    let screen_quiet = idle_ms >= s.profile.idle_ms && m.busy.is_none() && ready;
    let hook_phase = signals.and_then(|shared| {
        let sig = shared.lock().unwrap_or_else(|e| e.into_inner());
        sig.trusted_phase(screen_quiet)
    });
    let (idle, state_source) = match hook_phase {
        Some(phase) => (phase == HookPhase::Idle && m.dialog.is_none(), "hook"),
        None => (idle_ms >= s.profile.idle_ms, "screen"),
    };
    json!({
        "ok": true, "id": s.id, "name": s.name, "profile": s.profile.name, "pid": s.pid, "alive": alive,
        "exit_code": exit.as_ref().map(|e| e.code), "signal": exit.and_then(|e| e.signal),
        "idle_ms": idle_ms, "idle": idle, "state_source": state_source,
        "last_output_at": utc_iso(t.last_output_wall),
        "input_box_empty": input_box_empty, "dialog": m.dialog, "dialog_source": m.dialog_source, "busy": m.busy,
    })
}

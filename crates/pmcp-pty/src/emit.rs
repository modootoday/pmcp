use crate::proto::{Expect, Request};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::time::Duration;

const MAX_STDIN_BYTES: u64 = 1024 * 1024;
const MAX_MESSAGE_BYTES: usize = 4096;
const SOCKET_TIMEOUT: Duration = Duration::from_millis(250);

#[derive(Debug, PartialEq, Eq)]
pub struct NormalizedEvent {
    pub harness: String,
    pub kind: &'static str,
    pub message: Option<String>,
    pub session: Option<String>,
    pub tool: Option<String>,
    pub tool_call_id: Option<String>,
    pub fully_idle: Option<bool>,
}

fn str_at<'a>(v: &'a Value, keys: &[&str]) -> Option<&'a str> {
    for k in keys {
        if let Some(s) = v.get(*k).and_then(Value::as_str)
            && !s.is_empty()
        {
            return Some(s);
        }
    }
    None
}

fn truncate_utf8(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    s[..end].to_string()
}

fn canonical_harness(raw: &str) -> &'static str {
    match raw.to_ascii_lowercase().as_str() {
        "claude" | "claude-code" => "claude",
        "codex" | "codex-cli" => "codex",
        "gemini" | "gemini-cli" => "gemini",
        "agy" | "antigravity" => "agy",
        "grok" | "grok-cli" => "grok",
        "opencode" => "opencode",
        _ => "claude",
    }
}

fn detect_harness(
    explicit: Option<&str>,
    raw_event: Option<&str>,
    payload: &Value,
    env: &HashMap<String, String>,
) -> &'static str {
    if let Some(h) = explicit {
        return canonical_harness(h);
    }
    if env.contains_key("GROK_WORKSPACE_ROOT") || payload.get("workspaceRoot").is_some() {
        return "grok";
    }
    if payload.get("hookEventName").is_some()
        || payload.get("conversationId").is_some()
        || payload.get("fullyIdle").is_some()
        || payload.get("continuationActive").is_some()
    {
        return "agy";
    }
    if env.contains_key("GEMINI_PROJECT_DIR")
        || matches!(
            raw_event,
            Some("BeforeAgent" | "AfterAgent" | "BeforeTool" | "AfterTool")
        )
    {
        return "gemini";
    }
    if env.contains_key("CODEX_THREAD_ID") || env.contains_key("CODEX_SESSION_ID") {
        return "codex";
    }
    if matches!(
        raw_event,
        Some(
            "session.created"
                | "session.idle"
                | "session.status"
                | "chat.message"
                | "tool.execute.before"
                | "tool.execute.after"
                | "permission.asked"
        )
    ) {
        return "opencode";
    }
    "claude"
}

fn extract_tool(payload: &Value) -> Option<String> {
    if let Some(s) = str_at(payload, &["tool_name", "toolName"]) {
        return Some(s.to_string());
    }
    if let Some(s) = payload.get("tool").and_then(Value::as_str)
        && !s.is_empty()
    {
        return Some(s.to_string());
    }
    if let Some(s) = payload
        .get("tool")
        .and_then(|t| t.get("name"))
        .and_then(Value::as_str)
        && !s.is_empty()
    {
        return Some(s.to_string());
    }
    if let Some(s) = payload
        .get("toolCall")
        .and_then(|t| t.get("name"))
        .and_then(Value::as_str)
        && !s.is_empty()
    {
        return Some(s.to_string());
    }
    None
}

fn extract_session(payload: &Value) -> Option<String> {
    if let Some(s) = str_at(
        payload,
        &[
            "session_id",
            "sessionId",
            "conversationId",
            "thread_id",
            "threadId",
        ],
    ) {
        return Some(s.to_string());
    }
    payload
        .get("properties")
        .and_then(|p| p.get("sessionID").or_else(|| p.get("sessionId")))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

fn notification_waiting_reason(payload: &Value) -> Option<String> {
    let ntype = str_at(payload, &["notification_type", "notificationType", "type"]).unwrap_or("");
    let msg = str_at(payload, &["message", "title", "reason"]).unwrap_or("");
    let lower_type = ntype.to_ascii_lowercase();
    let lower_msg = msg.to_ascii_lowercase();

    // Idle reminders are not blocking approval dialogs.
    if lower_type == "idle_prompt" || lower_type == "auth_success" {
        return None;
    }
    let is_waiting = matches!(
        lower_type.as_str(),
        "permission_prompt" | "elicitation_dialog" | "toolpermission" | "waiting_for_input"
    ) || lower_type.contains("permission")
        || lower_type.contains("elicitation")
        || lower_msg.contains("permission")
        || lower_msg.contains("approval")
        || lower_msg.contains("confirm");
    if !is_waiting {
        return None;
    }
    let reason = if !ntype.is_empty() {
        ntype
    } else if !msg.is_empty() {
        msg
    } else {
        "waiting"
    };
    Some(truncate_utf8(reason, 256))
}

pub fn normalize_event(
    explicit_harness: Option<&str>,
    explicit_event: Option<&str>,
    payload: &Value,
    env: &HashMap<String, String>,
) -> Option<NormalizedEvent> {
    let raw_event = explicit_event.or_else(|| {
        str_at(
            payload,
            &["hook_event_name", "hookEventName", "event", "type"],
        )
    })?;
    let harness = detect_harness(explicit_harness, Some(raw_event), payload, env);

    // Grok CLI loads ~/.claude/settings.json in compatibility mode; skip duplicate claude hook.
    if harness == "claude"
        && (env.contains_key("GROK_WORKSPACE_ROOT") || payload.get("workspaceRoot").is_some())
    {
        return None;
    }

    let session = extract_session(payload);
    let tool = extract_tool(payload);
    let tool_call_id = str_at(
        payload,
        &["tool_use_id", "tool_call_id", "toolCallId", "call_id"],
    )
    .map(String::from);

    let (kind, message, fully_idle): (&'static str, Option<String>, Option<bool>) = match raw_event
    {
        "SessionStart" | "session_start" | "session.created" => ("session_start", None, None),
        "UserPromptSubmit" | "BeforeAgent" | "PreInvocation" | "prompt" | "turn_start"
        | "chat.message" => ("turn_start", None, None),
        "PreToolUse" | "BeforeTool" | "before_tool" | "tool_start" | "tool.execute.before" => {
            ("tool_start", None, None)
        }
        "PostToolUse" | "PostToolUseFailure" | "AfterTool" | "after_tool" | "tool_end"
        | "PermissionDenied" | "tool.execute.after" => ("tool_end", None, None),
        "PermissionRequest" | "permission" | "permission.asked" => {
            let reason = str_at(payload, &["message", "reason", "permission"])
                .or(tool.as_deref())
                .map(|s| truncate_utf8(s, 256));
            ("permission", reason, None)
        }
        "Notification" | "notification" => {
            let reason = notification_waiting_reason(payload)?;
            ("waiting", Some(reason), None)
        }
        "Stop" | "StopFailure" | "StopCancelled" | "Interrupt" | "AfterAgent" | "stop"
        | "turn_end" | "session.idle" => {
            let msg = str_at(
                payload,
                &[
                    "last_assistant_message",
                    "lastMessage",
                    "prompt_response",
                    "response",
                    "message",
                ],
            )
            .map(|s| truncate_utf8(s, MAX_MESSAGE_BYTES));
            let continuing = payload.get("continuationActive").and_then(Value::as_bool)
                == Some(true)
                || payload.get("fullyIdle").and_then(Value::as_bool) == Some(false);
            let fully_idle = if continuing { Some(false) } else { None };
            ("turn_end", msg, fully_idle)
        }
        "session.status" => {
            let st = payload
                .get("properties")
                .and_then(|p| p.get("status"))
                .and_then(|s| s.get("type").or(Some(s)))
                .and_then(Value::as_str)
                .or_else(|| payload.get("status").and_then(Value::as_str))?;
            match st {
                "busy" | "working" => ("turn_start", None, None),
                "idle" => ("turn_end", None, None),
                "retry" => ("waiting", Some("retry".into()), None),
                _ => return None,
            }
        }
        "SubagentStart" | "subagent_start" => {
            let agent = str_at(payload, &["agent_type", "agentType", "name"])
                .map(|s| truncate_utf8(s, 128));
            ("subagent_start", agent, None)
        }
        "SubagentStop" | "subagent_stop" => {
            let agent = str_at(payload, &["agent_type", "agentType", "name"])
                .map(|s| truncate_utf8(s, 128));
            ("subagent_stop", agent, None)
        }
        "SessionEnd" | "session_end" => ("session_end", None, None),
        _ => return None,
    };

    Some(NormalizedEvent {
        harness: harness.to_string(),
        kind,
        message,
        session,
        tool,
        tool_call_id,
        fully_idle,
    })
}

fn send_event(socket: &Path, req: &Request) {
    let Ok(line) = serde_json::to_string(req) else {
        return;
    };
    let Ok(mut stream) = crate::transport::UnixStream::connect(socket) else {
        return;
    };
    let _ = stream.set_write_timeout(Some(SOCKET_TIMEOUT));
    let _ = stream.set_read_timeout(Some(SOCKET_TIMEOUT));
    if stream.write_all(format!("{line}\n").as_bytes()).is_err() {
        return;
    }
    let _ = stream.flush();
    // Wait briefly for the one-line daemon reply so the state update lands before we exit.
    let mut reader = BufReader::new(stream);
    let mut reply = String::new();
    let _ = reader.read_line(&mut reply);
}

/// The reply for a hook that could not run at all, read from the raw arguments alone.
pub fn reply_without_running(raw: &[String]) -> &'static str {
    let value_of = |flag: &str| {
        let at = raw.iter().position(|a| a == flag)?;
        raw.get(at + 1).map(String::as_str)
    };
    stdout_reply(value_of("--harness"), value_of("--event"), None)
}

fn stdout_reply(
    explicit_harness: Option<&str>,
    explicit_event: Option<&str>,
    payload: Option<&Value>,
) -> &'static str {
    let is_agy = explicit_harness
        .map(canonical_harness)
        .is_some_and(|h| h == "agy")
        || payload
            .is_some_and(|p| p.get("hookEventName").is_some() || p.get("conversationId").is_some());
    let ev = explicit_event.or_else(|| {
        payload.and_then(|p| str_at(p, &["hookEventName", "hook_event_name", "event"]))
    });
    // Antigravity PreToolUse hooks require an explicit decision field; `{}` fails closed.
    if is_agy && ev == Some("PreToolUse") {
        r#"{"decision":"allow"}"#
    } else {
        "{}"
    }
}

// Fail-open native telemetry bridge: always prints a valid hook response and exits 0.
pub fn run(
    socket_override: Option<&Path>,
    explicit_harness: Option<&str>,
    explicit_event: Option<&str>,
) -> Result<(), String> {
    let env: HashMap<String, String> = std::env::vars().collect();
    let socket = socket_override.map(Path::to_path_buf).or_else(|| {
        env.get("PMCP_PTY_SOCKET")
            .filter(|s| !s.is_empty())
            .map(Into::into)
    });
    let session_id = env.get("PMCP_PTY_SESSION").filter(|s| !s.is_empty());
    let instance = env.get("PMCP_PTY_INSTANCE").filter(|s| !s.is_empty());

    let (Some(socket), Some(session_id), Some(instance)) = (socket, session_id, instance) else {
        let _ = writeln!(
            std::io::stdout(),
            "{}",
            stdout_reply(explicit_harness, explicit_event, None)
        );
        return Ok(());
    };

    let mut raw = String::new();
    let _ = std::io::stdin()
        .take(MAX_STDIN_BYTES)
        .read_to_string(&mut raw);
    let payload: Value = if raw.trim().is_empty() {
        Value::Object(Default::default())
    } else {
        serde_json::from_str(&raw).unwrap_or_else(|_| Value::Object(Default::default()))
    };

    if let Some(ev) = normalize_event(explicit_harness, explicit_event, &payload, &env) {
        let req = Request::Event {
            id: session_id.clone(),
            kind: ev.kind.to_string(),
            message: ev.message,
            session: ev.session,
            state_dir: None,
            tool: ev.tool,
            tool_call_id: ev.tool_call_id,
            harness: Some(ev.harness),
            fully_idle: ev.fully_idle,
            expect: Some(Expect {
                instance: Some(instance.clone()),
                pid: None,
                lease: None,
            }),
        };
        send_event(&socket, &req);
    }

    let _ = writeln!(
        std::io::stdout(),
        "{}",
        stdout_reply(explicit_harness, explicit_event, Some(&payload))
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn empty_env() -> HashMap<String, String> {
        HashMap::new()
    }

    #[test]
    fn normalizes_all_six_providers_cleanly() {
        let env = empty_env();

        // Claude Code PreToolUse & PermissionRequest
        let c_tool = normalize_event(
            Some("claude"),
            None,
            &json!({
                "hook_event_name": "PreToolUse",
                "session_id": "cl-1",
                "tool_name": "Bash",
                "tool_use_id": "tu-9"
            }),
            &env,
        )
        .unwrap();
        assert_eq!(c_tool.harness, "claude");
        assert_eq!(c_tool.kind, "tool_start");
        assert_eq!(c_tool.tool.as_deref(), Some("Bash"));
        assert_eq!(c_tool.tool_call_id.as_deref(), Some("tu-9"));
        assert_eq!(c_tool.session.as_deref(), Some("cl-1"));

        let c_perm = normalize_event(
            Some("claude"),
            None,
            &json!({ "hook_event_name": "PermissionRequest", "tool_name": "Edit" }),
            &env,
        )
        .unwrap();
        assert_eq!(c_perm.kind, "permission");
        assert_eq!(c_perm.message.as_deref(), Some("Edit"));

        // Claude idle_prompt notification is ignored so idle is not misclassified as dialog.
        assert_eq!(
            normalize_event(
                Some("claude"),
                None,
                &json!({
                    "hook_event_name": "Notification",
                    "notification_type": "idle_prompt",
                    "message": "Claude is waiting for your input"
                }),
                &env,
            ),
            None
        );

        // Codex CLI Interrupt -> turn_end
        let codex = normalize_event(
            Some("codex"),
            None,
            &json!({ "hook_event_name": "Interrupt", "thread_id": "th-7" }),
            &env,
        )
        .unwrap();
        assert_eq!(codex.harness, "codex");
        assert_eq!(codex.kind, "turn_end");
        assert_eq!(codex.session.as_deref(), Some("th-7"));

        // Gemini CLI BeforeAgent / AfterAgent / Notification(ToolPermission)
        let gem_start = normalize_event(
            Some("gemini"),
            None,
            &json!({ "hook_event_name": "BeforeAgent", "session_id": "g-1" }),
            &env,
        )
        .unwrap();
        assert_eq!(gem_start.kind, "turn_start");
        let gem_wait = normalize_event(
            Some("gemini"),
            None,
            &json!({ "hook_event_name": "Notification", "notification_type": "ToolPermission" }),
            &env,
        )
        .unwrap();
        assert_eq!(gem_wait.kind, "waiting");
        let gem_end = normalize_event(
            Some("gemini"),
            None,
            &json!({ "hook_event_name": "AfterAgent", "prompt_response": "done" }),
            &env,
        )
        .unwrap();
        assert_eq!(gem_end.kind, "turn_end");
        assert_eq!(gem_end.message.as_deref(), Some("done"));

        // Antigravity Stop with continuationActive=true keeps fully_idle=Some(false)
        let agy_mid = normalize_event(
            Some("antigravity"),
            None,
            &json!({
                "hookEventName": "Stop",
                "conversationId": "conv-42",
                "continuationActive": true,
                "fullyIdle": false
            }),
            &env,
        )
        .unwrap();
        assert_eq!(agy_mid.harness, "agy");
        assert_eq!(agy_mid.kind, "turn_end");
        assert_eq!(agy_mid.fully_idle, Some(false));
        assert_eq!(agy_mid.session.as_deref(), Some("conv-42"));

        // Grok CLI StopCancelled -> turn_end
        let grok = normalize_event(
            Some("grok"),
            None,
            &json!({ "hook_event_name": "StopCancelled", "workspaceRoot": "/repo" }),
            &env,
        )
        .unwrap();
        assert_eq!(grok.harness, "grok");
        assert_eq!(grok.kind, "turn_end");

        // OpenCode session.status
        let oc = normalize_event(
            Some("opencode"),
            Some("session.status"),
            &json!({ "properties": { "sessionID": "oc-9", "status": { "type": "busy" } } }),
            &env,
        )
        .unwrap();
        assert_eq!(oc.harness, "opencode");
        assert_eq!(oc.kind, "turn_start");
        assert_eq!(oc.session.as_deref(), Some("oc-9"));
    }

    #[test]
    fn suppresses_duplicate_claude_hook_when_running_inside_grok() {
        let mut env = empty_env();
        env.insert("GROK_WORKSPACE_ROOT".into(), "/repo".into());
        let suppressed = normalize_event(
            Some("claude"),
            None,
            &json!({ "hook_event_name": "Stop", "session_id": "g-1" }),
            &env,
        );
        assert_eq!(suppressed, None);

        // Native grok hook still fires cleanly.
        let allowed = normalize_event(
            Some("grok"),
            None,
            &json!({ "hook_event_name": "Stop", "session_id": "g-1" }),
            &env,
        );
        assert_eq!(allowed.unwrap().kind, "turn_end");
    }

    #[test]
    fn antigravity_pre_tool_use_emits_explicit_allow_decision() {
        assert_eq!(
            stdout_reply(Some("agy"), Some("PreToolUse"), None),
            r#"{"decision":"allow"}"#
        );
        assert_eq!(
            stdout_reply(
                Some("agy"),
                None,
                Some(&json!({ "hookEventName": "PreToolUse" }))
            ),
            r#"{"decision":"allow"}"#
        );
        assert_eq!(stdout_reply(Some("agy"), Some("PostToolUse"), None), "{}");
        assert_eq!(stdout_reply(Some("claude"), Some("PreToolUse"), None), "{}");
    }

    #[test]
    fn antigravity_tool_call_name_is_extracted() {
        let env = empty_env();
        let ev = normalize_event(
            Some("agy"),
            Some("PreToolUse"),
            &json!({
                "hookEventName": "PreToolUse",
                "conversationId": "conv-edit-1",
                "toolCall": { "name": "edit_file", "args": { "Path": "/repo/a.rs" } }
            }),
            &env,
        )
        .unwrap();
        assert_eq!(ev.harness, "agy");
        assert_eq!(ev.kind, "tool_start");
        assert_eq!(ev.tool.as_deref(), Some("edit_file"));
    }
}

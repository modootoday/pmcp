#!/usr/bin/env node
// Fallback UDS telemetry bridge when pmcp-pty is not on PATH; always prints {} and exits 0.
import { createConnection } from "node:net";

const socket = process.env.PMCP_PTY_SOCKET;
const sessionId = process.env.PMCP_PTY_SESSION;
const instance = process.env.PMCP_PTY_INSTANCE;

const args = process.argv.slice(2);
const hIdx = args.indexOf("--harness");
const explicitHarness = hIdx >= 0 ? args[hIdx + 1] : undefined;
const eIdx = args.indexOf("--event");
const explicitEvent = eIdx >= 0 ? args[eIdx + 1] : undefined;

function done(payload) {
  const h = (explicitHarness || "").toLowerCase();
  const isAgy =
    h === "agy" ||
    h === "antigravity" ||
    Boolean(payload && (payload.hookEventName || payload.conversationId));
  const ev =
    explicitEvent ||
    (payload && (payload.hookEventName || payload.hook_event_name));
  if (isAgy && ev === "PreToolUse") {
    process.stdout.write('{"decision":"allow"}\n');
  } else {
    process.stdout.write("{}\n");
  }
}

if (!socket || !sessionId || !instance) {
  done(null);
  process.exit(0);
}

const chunks = [];
let total = 0;
process.stdin.on("data", (c) => {
  if (total < 1024 * 1024) {
    chunks.push(c);
    total += c.length;
  }
});

process.stdin.on("end", () => {
  let payload = {};
  try {
    const raw = Buffer.concat(chunks).toString("utf8").trim();
    if (raw) payload = JSON.parse(raw);
  } catch {
    payload = {};
  }

  const rawEvent =
    payload.hook_event_name || payload.hookEventName || payload.event || "";
  const harness = (explicitHarness || "claude").toLowerCase();
  if (
    harness === "claude" &&
    (process.env.GROK_WORKSPACE_ROOT || payload.workspaceRoot)
  ) {
    done(payload);
    return;
  }

  const map = {
    SessionStart: "session_start",
    UserPromptSubmit: "turn_start",
    BeforeAgent: "turn_start",
    PreInvocation: "turn_start",
    PreToolUse: "tool_start",
    BeforeTool: "tool_start",
    PostToolUse: "tool_end",
    PostToolUseFailure: "tool_end",
    AfterTool: "tool_end",
    PermissionDenied: "tool_end",
    PermissionRequest: "permission",
    SubagentStart: "subagent_start",
    SubagentStop: "subagent_stop",
    Stop: "turn_end",
    StopCancelled: "turn_end",
    StopFailure: "turn_end",
    Interrupt: "turn_end",
    AfterAgent: "turn_end",
    SessionEnd: "session_end",
  };
  let kind = map[rawEvent] || null;
  let message =
    payload.last_assistant_message ||
    payload.lastMessage ||
    payload.prompt_response ||
    undefined;
  if (rawEvent === "Notification") {
    const ntype = String(payload.notification_type || payload.type || "");
    const lower = ntype.toLowerCase();
    const note = `${ntype} ${payload.message || ""}`.toLowerCase();
    if (
      lower !== "idle_prompt" &&
      lower !== "auth_success" &&
      /permission|elicitation|approval|confirm|waiting_for_input/.test(note)
    ) {
      kind = "waiting";
      message = ntype || String(payload.message || "waiting");
    }
  }
  if (!kind) {
    done(payload);
    return;
  }

  const fullyIdle =
    payload.continuationActive === true || payload.fullyIdle === false
      ? false
      : undefined;
  const req = {
    op: "event",
    id: sessionId,
    kind,
    harness: harness === "antigravity" ? "agy" : harness,
    session:
      payload.session_id ||
      payload.sessionId ||
      payload.conversationId ||
      payload.thread_id ||
      undefined,
    tool:
      payload.tool_name ||
      payload.toolName ||
      (typeof payload.tool === "string" ? payload.tool : payload.tool?.name) ||
      undefined,
    tool_call_id:
      payload.tool_use_id ||
      payload.tool_call_id ||
      payload.toolCallId ||
      undefined,
    message: typeof message === "string" ? message.slice(0, 4096) : undefined,
    ...(fullyIdle === false ? { fully_idle: false } : {}),
    expect: { instance },
  };

  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    done(payload);
  };
  const client = createConnection(socket);
  client.setTimeout(250, () => {
    client.destroy();
    finish();
  });
  client.on("error", () => {
    client.destroy();
    finish();
  });
  client.on("connect", () => {
    client.end(`${JSON.stringify(req)}\n`, finish);
  });
});

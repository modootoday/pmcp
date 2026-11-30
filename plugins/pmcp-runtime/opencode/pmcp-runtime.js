// Zero-spawn in-process OpenCode telemetry plugin for pmcp-pty and pmcp-tui.
import { createConnection } from "node:net";

function send(kind, extra = {}) {
  const socket = process.env.PMCP_PTY_SOCKET;
  const id = process.env.PMCP_PTY_SESSION;
  const instance = process.env.PMCP_PTY_INSTANCE;
  if (!socket || !id || !instance) return;
  const line = JSON.stringify({
    op: "event",
    id,
    kind,
    harness: "opencode",
    ...extra,
    expect: { instance },
  });
  try {
    const client = createConnection(socket);
    client.setTimeout(200, () => client.destroy());
    client.on("error", () => client.destroy());
    client.on("connect", () => client.end(`${line}\n`));
  } catch {
    // Fail-open so OpenCode never blocks on telemetry.
  }
}

export const PmcpRuntimePlugin = async () => ({
  event: async ({ event }) => {
    const type = event?.type;
    const props = event?.properties ?? {};
    const session = props.sessionID || props.sessionId || props.id;
    if (type === "session.created") {
      send("session_start", { session });
    } else if (type === "session.idle") {
      send("turn_end", { session });
    } else if (type === "session.status") {
      const st = props.status?.type ?? props.status;
      if (st === "busy") send("turn_start", { session });
      else if (st === "idle") send("turn_end", { session });
      else if (st === "retry") send("waiting", { session, message: "retry" });
    } else if (type === "permission.asked") {
      send("permission", {
        session,
        message: props.permission || props.title || "permission",
      });
    }
  },
  "chat.message": async (input) => {
    send("turn_start", { session: input?.sessionID });
  },
  "tool.execute.before": async (input) => {
    send("tool_start", {
      session: input?.sessionID,
      tool: input?.tool,
      tool_call_id: input?.callID,
    });
  },
  "tool.execute.after": async (input) => {
    send("tool_end", {
      session: input?.sessionID,
      tool: input?.tool,
      tool_call_id: input?.callID,
    });
  },
});

export default PmcpRuntimePlugin;

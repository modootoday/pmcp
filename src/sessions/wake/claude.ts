import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";

import type { SessionRecord } from "../types.js";
import {
  userInbound,
  wakeHeld,
  type InboundSetting,
} from "./claude-inbound.js";
import { claudeSocket, type ClaudeSessionFile } from "./claude-socket.js";
import type { Transport, WakeEnv, WakeResult } from "./types.js";

// Claude Code's documented cross-session inbox (code.claude.com/docs/en/cross-session-messaging).
const socketOf = (
  record: SessionRecord,
  context: WakeEnv,
): ClaudeSessionFile | null => claudeSocket(record.session, context.home);

// One NDJSON frame per connection, closed at once (the inbox drops a connection idle for 30 s).
// The auth line is the poster's own session token, so it is sent only to the poster's own socket.
export function frames(
  text: string,
  socket: string,
  env: WakeEnv["env"],
): string {
  const lines: string[] = [];
  const token = env["CLAUDE_CODE_MESSAGING_TOKEN"];
  if (token && env["CLAUDE_CODE_MESSAGING_SOCKET"] === socket)
    lines.push(JSON.stringify({ type: "auth", token }));
  lines.push(
    JSON.stringify({
      type: "user",
      message: { role: "user", content: text },
      from: "pmcp",
      msg_id: randomUUID(),
    }),
  );
  return `${lines.join("\n")}\n`;
}

function post(socket: string, payload: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const connection = createConnection(socket);
    const timer = setTimeout(
      () => connection.destroy(new Error("timed out")),
      5000,
    );
    connection.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    connection.on("connect", () => connection.end(payload));
    connection.on("close", (failed) => {
      clearTimeout(timer);
      if (!failed) resolve();
    });
  });
}

export const claudeInbox: Transport = {
  probe: (record, context) =>
    socketOf(record, context) ? "claude-inbox" : null,
  async wake(record, text, context): Promise<WakeResult> {
    const base = { session: record.session, runtime: "claude" };
    const file = socketOf(record, context);
    if (!file?.messagingSocketPath)
      return {
        ...base,
        outcome: "not-wakeable",
        detail: "no live Claude session file with an inbox socket",
      };
    try {
      await post(
        file.messagingSocketPath,
        frames(text, file.messagingSocketPath, context.env),
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return {
        ...base,
        outcome: "failed",
        transport: "claude-inbox",
        detail: reason,
      };
    }
    // Claude Code applies the target's own inbound controls; pmcp never changes them.
    const inbound = userInbound(context.home);
    const state = targetState(record, file, inbound);
    const detail = `posted to ${file.messagingSocketPath}; target ${state}`;
    return {
      ...base,
      outcome: postOutcome(record, inbound),
      transport: "claude-inbox",
      detail,
    };
  },
};

// A post the target holds or refuses started no turn, so it is not reported as woken.
export function postOutcome(
  record: SessionRecord,
  inbound: InboundSetting,
): "woken" | "held" | "refused" {
  if (inbound === "refuse") return "refused";
  if (wakeHeld(record, inbound)) return "held";
  return "woken";
}

// What the target will do with the post: start a turn, queue it behind its own, or hold it.
export function targetState(
  record: SessionRecord,
  file: ClaudeSessionFile,
  inbound: InboundSetting,
): string {
  if (inbound === "refuse")
    return "refuses cross-session messages (crossSessionInbound refuse)";
  if (wakeHeld(record, inbound))
    return "held for approval: Claude drops it after 5 minutes unless someone approves it in that session (set crossSessionInbound to accept in the user settings)";
  const status = file.status ?? record.status;
  if (status === "working") return "busy";
  return status ?? "unknown";
}

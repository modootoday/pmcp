import type { HookInput } from "../../contract.js";
import { alive, runtimePid } from "../../../sessions/liveness.js";
import { ptyFields, ptyRef } from "../../../sessions/wake/pty-ref.js";
import { notifyHost } from "./pty-events.js";
import type { SessionRecord } from "../../../sessions/types.js";
import { noOptions, pass, type Policy } from "../types.js";

const ALL_EVENTS = [
  "session_start",
  "prompt",
  "before_tool",
  "after_tool",
  "stop",
  "session_end",
  "notification",
] as const;

function fields(input: HookInput): Partial<SessionRecord> {
  const cwd = { cwd: input.cwd };
  if (input.event === "session_start")
    return { ...cwd, status: "idle", runtime: input.runtime };
  if (input.event === "prompt")
    return { ...cwd, status: "working", waiting: "" };
  if (input.event === "after_tool") return { ...cwd, status: "working" };
  if (input.event === "notification") {
    const reason = input.notification?.type || input.notification?.message;
    return { status: "waiting", waiting: reason ?? "" };
  }
  if (input.event === "stop") {
    return {
      status: "idle",
      waiting: "",
      lastMessage: (input.stop?.lastMessage ?? "").slice(0, 200),
    };
  }
  const tool = input.tool;
  const action = tool?.command
    ? `${tool.native}: ${tool.command.slice(0, 80)}`
    : (tool?.native ?? "");
  return { ...cwd, status: "working", lastAction: action };
}

export function ptyDrifted(
  record: SessionRecord | null,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const inst = env["PMCP_PTY_INSTANCE"];
  const sock = env["PMCP_PTY_SOCKET"];
  const sess = env["PMCP_PTY_SESSION"];
  if (!inst || !sock || !sess) return false;
  const cur = record ? ptyRef(record) : null;
  if (!cur) return true;
  return cur.instance !== inst || cur.socket !== sock || cur.session !== sess;
}

// Capture the runtime pid so liveness does not depend only on heartbeat timing.
export const registry: Policy<object> = {
  id: "sessions.registry",
  events: ALL_EVENTS,
  tools: ["shell", "edit"],
  fail: "open",
  defaultMode: "warn",
  options: noOptions,
  evaluate(input, ctx) {
    const session = input.session.id;
    if (!session) return pass;
    if (input.event === "session_end") {
      const exiting = ctx.store.registry.get(session);
      ctx.store.registry.remove(session);
      notifyHost(exiting, input, ctx.store.dir);
      return pass;
    }
    const known = ctx.store.registry.get(session);
    const dead = known?.pid !== undefined && !alive(known.pid);
    // Resumed sessions (after daemon restart) skip SessionStart; refresh dead pid / drifted pty ref.
    const starting =
      known?.pid === undefined ||
      input.event === "session_start" ||
      dead ||
      ptyDrifted(known, process.env);
    const runtime = starting ? runtimePid() : undefined;
    const pid = runtime === undefined ? {} : { pid: runtime };
    const runtimeField =
      starting || known?.runtime === undefined
        ? { runtime: input.runtime }
        : {};
    // The pmcp-pty host this runtime runs in, when it is the hosted process itself.
    const hosted = runtime === undefined ? {} : ptyFields(process.env, runtime);
    const clearStalePty =
      dead &&
      known !== null &&
      hosted.pty === undefined &&
      known["pty"] !== undefined
        ? { pty: undefined }
        : {};
    // The policy a session started under, so status can say when it predates the current one.
    const policy = starting ? { startPolicy: ctx.policySha256 } : {};
    const wake = input.session.wakeUrl
      ? { wakeUrl: input.session.wakeUrl }
      : {};
    const mode = input.session.permissionMode
      ? { permissionMode: input.session.permissionMode }
      : {};
    const rawLane = process.env["ARKS_LANE"]?.trim();
    const lane = rawLane ? { lane: rawLane } : {};
    const record = ctx.store.registry.upsert(session, {
      ...fields(input),
      ...runtimeField,
      ...pid,
      ...policy,
      ...wake,
      ...mode,
      ...lane,
      ...clearStalePty,
      ...hosted,
    });
    notifyHost(record, input, ctx.store.dir);
    return pass;
  },
};

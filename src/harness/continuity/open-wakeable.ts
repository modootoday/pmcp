import { spawn } from "node:child_process";
import { basename } from "node:path";
import { ptyBinary } from "../../native/binary.js";
import { codexMailboxRoots } from "../../sessions/mailbox/codex-access.js";
import { stateHome } from "../../sessions/state-dir.js";
import { ptyRequest } from "../adapters/pty/client.js";
import { codexConfiguredRoots } from "./codex-config.js";
import { historyLaunch } from "./open-history.js";

export type WakeableRuntime = "codex" | "antigravity" | "claude";

export type PtyRequestFn = typeof ptyRequest;

export interface WakeableOpenOptions {
  readonly name?: string;
  readonly detach?: boolean;
  readonly request?: PtyRequestFn;
  /** How long a swap waits between asking again for a stopped session to be removed. */
  readonly removeRetryMs?: number;
}

const REMOVE_ATTEMPTS = 40;

// The host answers a kill once the signal is sent and refuses to remove a session that has not
// exited yet, so the removal is asked again until the process is gone.
async function removeStopped(
  send: PtyRequestFn,
  socket: string,
  id: string,
  retryMs: number,
): Promise<Record<string, unknown>> {
  let reply = await send(socket, { op: "remove", id }, 15_000);
  for (
    let attempt = 1;
    attempt < REMOVE_ATTEMPTS && reply["code"] === "conflict";
    attempt += 1
  ) {
    await new Promise((resolve) => setTimeout(resolve, retryMs));
    reply = await send(socket, { op: "remove", id }, 15_000);
  }
  return reply;
}

export interface SwapWakeableResult {
  readonly ok: true;
  readonly previous: string;
  readonly id: string;
  readonly name: string;
  readonly runtime: WakeableRuntime;
  readonly exitCode?: number;
}

const SESSION_NAME_CHARS = /[^a-zA-Z0-9._-]+/g;

export function defaultSessionName(cwd: string): string | undefined {
  const cleaned = basename(cwd)
    .replace(SESSION_NAME_CHARS, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned.length > 0 ? cleaned : undefined;
}

export function wakeableSpawnRequest(
  runtime: WakeableRuntime,
  launch: { executable: string; args: string[]; cwd: string },
  stateDir: string,
  model?: string,
  writableRoots: readonly string[] = [],
  name?: string,
): Record<string, unknown> {
  const named = name ? { name } : {};
  if (runtime === "antigravity") {
    return {
      op: "spawn",
      ...named,
      argv: [
        launch.executable,
        ...(model ? ["--model", model] : []),
        ...launch.args,
      ],
      cwd: launch.cwd,
      env: { XDG_STATE_HOME: stateDir },
      profile: "agy",
      delivery_setup: true,
    };
  }
  if (runtime === "claude") {
    return {
      op: "spawn",
      ...named,
      argv: [
        launch.executable,
        ...(model ? ["--model", model] : []),
        ...launch.args,
      ],
      cwd: launch.cwd,
      env: { XDG_STATE_HOME: stateDir },
      profile: "claude",
      delivery_setup: true,
    };
  }
  return {
    op: "spawn",
    ...named,
    argv: [
      launch.executable,
      ...(model ? ["--model", model] : []),
      "--no-alt-screen",
      "--sandbox",
      "workspace-write",
      "--ask-for-approval",
      "on-request",
      ...launch.args,
    ],
    cwd: launch.cwd,
    env: { XDG_STATE_HOME: stateDir },
    profile: "codex",
    delivery_setup: true,
    codex_writable_roots: writableRoots,
  };
}

async function resolveWritableRoots(
  runtime: WakeableRuntime,
  launch: { executable: string; cwd: string },
): Promise<readonly string[]> {
  if (runtime !== "codex") return [];
  const mailboxRoots = await codexMailboxRoots(launch.cwd, process.env);
  if (!mailboxRoots.length) return [];
  return [
    ...new Set([
      ...(await codexConfiguredRoots(launch.executable, launch.cwd)),
      ...mailboxRoots,
    ]),
  ];
}

function attachPty(
  binary: string,
  id: string,
  socket: string,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, ["attach", id, "--socket", socket], {
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
}

async function spawnWakeable(
  runtime: WakeableRuntime,
  launch: {
    executable: string;
    args: string[];
    cwd: string;
    deskName?: string;
  },
  socket: string,
  model?: string,
  options: WakeableOpenOptions = {},
): Promise<{ id: string; name: string }> {
  const send = options.request ?? ptyRequest;
  const writableRoots = await resolveWritableRoots(runtime, launch);
  const explicitName = options.name?.trim() || undefined;
  let assignedName =
    explicitName ?? launch.deskName ?? defaultSessionName(launch.cwd);
  const stateDir = stateHome(process.env);
  let reply = await send(
    socket,
    wakeableSpawnRequest(
      runtime,
      launch,
      stateDir,
      model,
      writableRoots,
      assignedName,
    ),
    30_000,
  );
  // Fall back to an auto-assigned id only when the name was inferred from cwd.
  if (
    reply["ok"] !== true &&
    reply["code"] === "conflict" &&
    !explicitName &&
    assignedName
  ) {
    assignedName = undefined;
    reply = await send(
      socket,
      wakeableSpawnRequest(runtime, launch, stateDir, model, writableRoots),
      30_000,
    );
  }
  if (reply["ok"] !== true || typeof reply["id"] !== "string") {
    throw new Error(
      `history_terminal_start_failed: ${String(reply["code"] ?? "unknown")}`,
    );
  }
  const id = reply["id"];
  return { id, name: assignedName ?? id };
}

export async function openWakeableHistory(
  runtime: WakeableRuntime,
  archive: string,
  socket: string,
  model?: string,
  options: WakeableOpenOptions = {},
): Promise<number> {
  if (!options.detach && !process.stdin.isTTY) {
    throw new Error("history_attach_requires_terminal");
  }
  const binary = options.detach ? null : ptyBinary(process.env);
  if (!options.detach && !binary) throw new Error("terminal_host_missing");
  const launch = await historyLaunch(runtime, archive);
  const started = await spawnWakeable(runtime, launch, socket, model, options);
  if (options.detach) return 0;
  return attachPty(binary!, started.id, socket);
}

export async function swapWakeableHistory(
  previousId: string,
  runtime: WakeableRuntime,
  archive: string,
  socket: string,
  model?: string,
  options: WakeableOpenOptions = {},
): Promise<SwapWakeableResult> {
  if (!options.detach && !process.stdin.isTTY) {
    throw new Error("history_attach_requires_terminal");
  }
  const binary = options.detach ? null : ptyBinary(process.env);
  if (!options.detach && !binary) throw new Error("terminal_host_missing");
  // Validate archive and target worktree before terminating the current session.
  const launch = await historyLaunch(runtime, archive);
  const send = options.request ?? ptyRequest;
  const killReply = await send(socket, { op: "kill", id: previousId }, 15_000);
  if (killReply["ok"] !== true && killReply["code"] !== "not_found") {
    throw new Error(
      `history_swap_stop_failed: ${String(killReply["code"] ?? "unknown")}`,
    );
  }
  if (killReply["ok"] === true) {
    const removeReply = await removeStopped(
      send,
      socket,
      previousId,
      options.removeRetryMs ?? 250,
    );
    if (removeReply["ok"] !== true && removeReply["code"] !== "not_found") {
      throw new Error(
        `history_swap_remove_failed: ${String(removeReply["code"] ?? "unknown")}`,
      );
    }
  }
  const started = await spawnWakeable(runtime, launch, socket, model, options);
  if (options.detach) {
    return {
      ok: true,
      previous: previousId,
      id: started.id,
      name: started.name,
      runtime,
    };
  }
  const exitCode = await attachPty(binary!, started.id, socket);
  return {
    ok: true,
    previous: previousId,
    id: started.id,
    name: started.name,
    runtime,
    exitCode,
  };
}

export async function openWakeableCodex(
  archive: string,
  socket: string,
  model?: string,
  options?: WakeableOpenOptions,
): Promise<number> {
  return openWakeableHistory("codex", archive, socket, model, options);
}

export async function openWakeableAntigravity(
  archive: string,
  socket: string,
  model?: string,
  options?: WakeableOpenOptions,
): Promise<number> {
  return openWakeableHistory("antigravity", archive, socket, model, options);
}

export async function openWakeableClaude(
  archive: string,
  socket: string,
  model?: string,
  options?: WakeableOpenOptions,
): Promise<number> {
  return openWakeableHistory("claude", archive, socket, model, options);
}

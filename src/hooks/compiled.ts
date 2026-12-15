// Check the compiled hash so unreviewed policy edits cannot change enforcement.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { MailboxSettings } from "../sessions/types.js";
import type { GateLocation, LeaseFiles } from "../sessions/lease-files.js";
import type { FailureSettings } from "./dispatch/failure.js";
import type { FailureCall } from "./runtimes/failure-call.js";
import type { Mode, RuntimeId } from "./contract.js";
import {
  rememberVerified,
  stampOf,
  verifiedBefore,
} from "./integrity-cache.js";
import type { LogSettings } from "../logging/settings.js";
import { lockProblem } from "./lock-text.js";

export const HOOK_DIRECTORY = ".agents/pmcp-hooks";
export const POLICY_FILE = `${HOOK_DIRECTORY}/policy.json`;
export const HOOK_FILE = `${HOOK_DIRECTORY}/hook.mjs`;
export const HOOK_BODY_FILE = `${HOOK_DIRECTORY}/hook-body.mjs`;
export const LOCK_FILE = "pmcp.lock";

export type AskFallback = "deny" | "warn";

export interface CompiledGuard {
  readonly id: string;
  readonly mode: Mode;

  readonly options: Readonly<Record<string, unknown>>;
}

export interface CompiledCustom {
  readonly name: string;
  readonly command: readonly string[];
  readonly event:
    "before_shell" | "after_edit" | "stop" | "session_start" | "prompt";
  readonly targets: readonly RuntimeId[];
  readonly timeoutMs: number;
  // A script under .agents/guards/ is pinned by its hash, an installed program by its version.
  readonly guardSha256?: string;
  readonly version?: string;
  // Absent means deny, so a policy.json from before modes keeps its meaning and its hash.
  readonly mode?: Exclude<Mode, "graded" | "off">;
}

// [[hooks.guards.external]]: a project checker run on each edited path its globs match.
export interface CompiledExternal {
  readonly name: string;
  readonly paths: readonly string[];
  readonly command: readonly string[];
  readonly timeoutMs: number;
  readonly mode: "deny" | "warn" | "observe";
  // The new text goes on stdin, so an edit is checked before it is written.
  readonly stdin?: true;
  // A checker that cannot answer refuses the edit only with "deny"; absent means allow.
  readonly onError?: "deny";
}

export interface CompiledPolicy {
  readonly contract: 2;
  // Set by readCompiled from the lock-verified hash; never written to policy.json.
  readonly policySha256?: string;
  readonly targets: readonly RuntimeId[];
  readonly emergencyOffFile?: string;
  // [hooks.failure], only when declared.
  readonly failure?: FailureSettings;
  // How the loader reads a tool call per runtime when the body cannot load.
  readonly failureCalls?: Readonly<Record<string, FailureCall>>;

  readonly stateDir?: string;

  readonly logFile?: string;
  readonly log: LogSettings;
  readonly sessions: {
    readonly staleMs: number;
    readonly keepBroadcasts: number;
    // Absent in policies compiled before the mailbox; the store then keeps it off.
    readonly mailbox?: MailboxSettings;
    readonly leaseFiles?: Readonly<Record<string, LeaseFiles>>;
    readonly pauseFile?: string;
    readonly gate?: GateLocation;
  };
  readonly guards: readonly CompiledGuard[];
  readonly custom: readonly CompiledCustom[];
  // Only when declared, so other projects keep the same policy.json and hash.
  readonly external?: readonly CompiledExternal[];

  readonly lowering: Readonly<
    Partial<Record<RuntimeId, { readonly ask: AskFallback }>>
  >;
  // Only in the system tier's /etc/pmcp/policy.json; a project policy never carries it.
  readonly system?: SystemSection;
}

// The system floor's own facts: the paths outside any project that hold the guards, and the
// environment the hook and the programs it runs use whatever the runtime passed.
export interface SystemSection {
  readonly protect: {
    readonly files: readonly string[];
    readonly trees: readonly string[];
    // Relative to the project root of each call.
    readonly projectFiles: readonly string[];
  };
  readonly env: Readonly<Record<string, string>>;
  readonly node: string;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export class PolicyIntegrityError extends Error {}

// pmcp.lock cannot be parsed (a merge left conflict markers in it, say), so policy.json cannot
// be verified; the entry then lets only the lock's repair through.
export class LockUnreadableError extends PolicyIntegrityError {}

const MISMATCH =
  "policy.json does not match pmcp.lock; review the change and run pmcp project";

function readLockFile(path: string): {
  outputs?: { path?: unknown; sha256?: unknown }[];
} {
  const text = readFileSync(path, "utf8");
  try {
    return JSON.parse(text) as ReturnType<typeof readLockFile>;
  } catch {
    throw new LockUnreadableError(lockProblem(text));
  }
}

// cache: false never reads or writes the verdict cache, which lives in a user-writable directory.
export function readCompiled(
  root: string,
  options: { readonly cache?: boolean } = {},
): CompiledPolicy {
  const policyPath = join(root, POLICY_FILE);
  const files = [policyPath, join(root, LOCK_FILE)];
  const before = options.cache === false ? null : stampOf(files);
  const text = readFileSync(policyPath, "utf8");
  const lock = readLockFile(files[1]!);
  const entry = lock.outputs?.find((output) => output.path === POLICY_FILE);
  const expected = typeof entry?.sha256 === "string" ? entry.sha256 : null;
  if (expected === null) throw new PolicyIntegrityError(MISMATCH);
  // Trust a cached verdict only when neither file changed while it was read.
  const stamp = before !== null && before === stampOf(files) ? before : null;
  const cached = stamp !== null && verifiedBefore(policyPath, stamp, expected);
  if (!cached) {
    if (expected !== sha256(text)) throw new PolicyIntegrityError(MISMATCH);
    if (stamp !== null) rememberVerified(policyPath, stamp, expected);
  }
  const compiled = JSON.parse(text) as CompiledPolicy;
  if (compiled.contract !== 2)
    throw new PolicyIntegrityError("Unknown policy.json contract");
  // The verified hash travels with the policy; it is never read from the file itself.
  return { ...compiled, policySha256: expected };
}

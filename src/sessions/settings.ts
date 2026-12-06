import { projectStateDir } from "./state-dir.js";
import { createFilesStore } from "./files-store.js";
import { FOLLOWUP_DEFAULTS } from "./mailbox/followup-settings.js";
import type { MailboxSettings, SessionStore } from "./types.js";
import {
  leaseFilesFor,
  pauseFileFor,
  readGateLocation,
  readLeaseFiles,
  readPauseFile,
  type GateLocation,
  type LeaseFiles,
} from "./lease-files.js";

export interface StoreSettings {
  readonly stateDir?: string;
  readonly staleMs: number;
  readonly keepBroadcasts: number;
  readonly mailbox?: MailboxSettings;
  // Lease files outside the state dir, and the gate tree their ${gate_dir} paths follow.
  readonly leaseFiles?: Readonly<Record<string, LeaseFiles>>;
  // The pause outside the state dir, as written; ${gate_dir} follows the same gate tree.
  readonly pauseFile?: string;
  readonly gate?: GateLocation;
}

export const MAILBOX_EVENTS = [
  "session_start",
  "prompt",
  "before_tool",
  "after_tool",
] as const;

export type MailboxEvent = (typeof MAILBOX_EVENTS)[number];

declare module "./types.js" {
  interface MailboxSettings {
    readonly events?: readonly MailboxEvent[];
  }
}

const MAILBOX_KEYS = [
  "enabled",
  "ttl_minutes",
  "max_delivered",
  "audit",
  "archive_days",
  "wake",
  "events",
  "rewake_after",
  "escalate_after",
  "escalate_to",
];

export function readMailboxEvents(value: unknown): readonly MailboxEvent[] {
  if (
    !Array.isArray(value) ||
    !value.every((item) => typeof item === "string")
  ) {
    throw new Error("[sessions.mailbox] events must be a list of strings");
  }
  const bad = value.find(
    (event) => !MAILBOX_EVENTS.includes(event as MailboxEvent),
  );
  if (bad) {
    throw new Error(`[sessions.mailbox] events cannot include ${bad}`);
  }
  return value as MailboxEvent[];
}

function flag(value: unknown, where: string, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean")
    throw new Error(`${where} must be true or false`);
  return value;
}

// A missing [sessions.mailbox] table leaves the mailbox off; a declared one turns it on.
export function readMailbox(raw: unknown): MailboxSettings {
  if (raw === undefined) {
    return { enabled: false, ttlMinutes: 1440, maxDelivered: 5, audit: true };
  }
  const mailbox = table(raw, "[sessions.mailbox]");
  const unknown = Object.keys(mailbox).find(
    (key) => !MAILBOX_KEYS.includes(key),
  );
  if (unknown) throw new Error(`[sessions.mailbox] unknown key ${unknown}`);
  const events =
    mailbox["events"] !== undefined
      ? readMailboxEvents(mailbox["events"])
      : undefined;
  const ttlMinutes = positiveInteger(
    mailbox["ttl_minutes"],
    "[sessions.mailbox] ttl_minutes",
    1440,
  );
  return {
    enabled: flag(mailbox["enabled"], "[sessions.mailbox] enabled", true),
    ttlMinutes,
    maxDelivered: positiveInteger(
      mailbox["max_delivered"],
      "[sessions.mailbox] max_delivered",
      5,
    ),
    audit: flag(mailbox["audit"], "[sessions.mailbox] audit", true),
    // Omit default archiveDays so compiled policy hashes stay unchanged when unset.
    ...(mailbox["archive_days"] !== undefined
      ? {
          archiveDays: nonNegativeInteger(
            mailbox["archive_days"],
            "[sessions.mailbox] archive_days",
          ),
        }
      : {}),
    // Only when set, so mailboxes without the key keep the same compiled policy and hash.
    ...(mailbox["wake"] !== undefined
      ? { wake: flag(mailbox["wake"], "[sessions.mailbox] wake", true) }
      : {}),
    ...(events !== undefined ? { events } : {}),
    ...readFollowup(mailbox, ttlMinutes),
  };
}

function minutesKey(
  mailbox: Readonly<Record<string, unknown>>,
  key: string,
): number | undefined {
  if (mailbox[key] === undefined) return undefined;
  return nonNegativeInteger(mailbox[key], `[sessions.mailbox] ${key}`);
}

// Only the keys that are set, so compiled policy hashes stay unchanged when none is.
function readFollowup(
  mailbox: Readonly<Record<string, unknown>>,
  ttlMinutes: number,
) {
  const rewakeAfter = minutesKey(mailbox, "rewake_after");
  const escalateAfter = minutesKey(mailbox, "escalate_after");
  const escalateTo = mailbox["escalate_to"];
  if (
    escalateTo !== undefined &&
    (typeof escalateTo !== "string" ||
      !/^(?:(?:role|alias):)?[\w.-]+$/u.test(escalateTo))
  )
    throw new Error(
      "[sessions.mailbox] escalate_to must be a role name, role:<name> or alias:<name>",
    );
  checkOrder(
    activeRewake(mailbox, rewakeAfter),
    escalateAfter ?? FOLLOWUP_DEFAULTS.escalateAfter,
  );
  withinTtl("rewake_after", rewakeAfter, ttlMinutes);
  withinTtl("escalate_after", escalateAfter, ttlMinutes);
  return {
    ...(rewakeAfter !== undefined ? { rewakeAfter } : {}),
    ...(escalateAfter !== undefined ? { escalateAfter } : {}),
    ...(typeof escalateTo === "string" ? { escalateTo } : {}),
  };
}

// wake = false turns the rewake off, so its order against escalate_after no longer matters.
function activeRewake(
  mailbox: Readonly<Record<string, unknown>>,
  rewakeAfter: number | undefined,
): number {
  if (mailbox["wake"] === false) return 0;
  return rewakeAfter ?? FOLLOWUP_DEFAULTS.rewakeAfter;
}

function checkOrder(rewake: number, escalate: number) {
  if (rewake === 0 || escalate === 0 || escalate > rewake) return;
  throw new Error(
    `[sessions.mailbox] escalate_after (${escalate}) must be greater than rewake_after (${rewake})`,
  );
}

// A step set later than ttl_minutes would never run: the message expires first. Defaults are
// not checked, so a short ttl_minutes set before these keys existed stays valid.
function withinTtl(key: string, minutes: number | undefined, ttl: number) {
  if (minutes === undefined || minutes <= ttl) return;
  throw new Error(
    `[sessions.mailbox] ${key} (${minutes}) must not exceed ttl_minutes (${ttl})`,
  );
}

function table(
  value: unknown,
  where: string,
): Readonly<Record<string, unknown>> {
  if (value === undefined) return {};
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${where} must be a table`);
  return value as Record<string, unknown>;
}

function nonNegativeInteger(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${where} must be a non-negative integer`);
  }
  return value;
}

function positiveInteger(
  value: unknown,
  where: string,
  fallback: number,
): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${where} must be a positive integer`);
  }
  return value;
}

export function readStoreSettings(raw: unknown, git?: unknown): StoreSettings {
  const sessions = table(raw, "[sessions]");
  if ((sessions["store"] ?? "files") !== "files")
    throw new Error('[sessions] store must be "files"');
  const stateDir = sessions["state_dir"];
  if (
    stateDir !== undefined &&
    (typeof stateDir !== "string" || stateDir === "")
  ) {
    throw new Error("[sessions] state_dir must be a path");
  }
  const registry = table(sessions["registry"], "[sessions.registry]");
  const broadcast = table(sessions["broadcast"], "[sessions.broadcast]");
  return {
    ...(typeof stateDir === "string" ? { stateDir } : {}),
    staleMs:
      positiveInteger(
        registry["stale_minutes"],
        "[sessions.registry] stale_minutes",
        30,
      ) * 60_000,
    keepBroadcasts: positiveInteger(
      broadcast["keep"],
      "[sessions.broadcast] keep",
      10,
    ),
    mailbox: readMailbox(sessions["mailbox"]),
    ...sharedFileSettings(sessions["leases"], sessions["pause_file"], git),
  };
}

function sharedFileSettings(leases: unknown, pause: unknown, git: unknown) {
  const leaseFiles = readLeaseFiles(leases);
  const pauseFile = readPauseFile(pause);
  const hasLeases = Object.keys(leaseFiles).length > 0;
  if (!hasLeases && !pauseFile) return {};
  const gate = readGateLocation(git);
  return {
    ...(hasLeases ? { leaseFiles } : {}),
    ...(pauseFile ? { pauseFile } : {}),
    ...(Object.keys(gate).length > 0 ? { gate } : {}),
  };
}

export function openStore(
  root: string,
  settings: StoreSettings,
  env: Readonly<Record<string, string | undefined>> = process.env,
): SessionStore {
  const dir = projectStateDir(root, settings.stateDir, env);
  const pauseFile = pauseFileFor(
    root,
    dir,
    settings.pauseFile,
    settings.gate,
    env,
  );
  return createFilesStore(dir, {
    ...settings,
    leaseFiles: leaseFilesFor(
      root,
      dir,
      settings.leaseFiles,
      settings.gate,
      env,
    ),
    ...(pauseFile ? { pauseFile } : {}),
  });
}

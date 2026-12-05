import {
  BYPASS_MODE,
  recordedMode,
  userInbound,
  type InboundSetting,
} from "../../sessions/wake/claude-inbound.js";
import type { LiveRecord } from "../../sessions/types.js";
import type { Finding } from "./types.js";

const CHECK = "Claude wakes reach sessions that bypass permissions";

// What a user setting that stops every wake does to it, whatever the session's mode.
const BLOCKING: Partial<Record<InboundSetting, string>> = {
  hold: 'is "hold": every wake is held for 5 minutes, then lost',
  refuse: 'is "refuse": every wake is refused',
  invalid:
    'is not "accept", "hold" or "refuse": no wake is accepted, so each is held or lost',
};

function blocking(inbound: InboundSetting): string | undefined {
  const effect = BLOCKING[inbound];
  if (!effect) return undefined;
  return `crossSessionInbound in the user Claude settings ${effect}`;
}

// A live Claude session in bypassPermissions holds a pmcp wake for 5 minutes, then drops it,
// unless the user settings accept cross-session messages. A warning only: pmcp never edits them.
export function claudeInboundFinding(
  live: readonly LiveRecord[],
  home: string,
): Finding | null {
  const claude = live.filter((record) => record.runtime === "claude");
  if (claude.length === 0) return null;
  const name = (record: LiveRecord) =>
    record.alias || record.session.slice(0, 8);
  const unknown = claude.filter((record) => !recordedMode(record)).map(name);
  const bypass = claude
    .filter((record) => recordedMode(record) === BYPASS_MODE)
    .map(name);
  const inbound = userInbound(home);
  const parts: string[] = [];
  const stop = blocking(inbound);
  if (stop) parts.push(stop);
  if (!stop && bypass.length > 0 && inbound !== "accept")
    parts.push(
      `${bypass.join(", ")} run in ${BYPASS_MODE} and the user Claude settings do not set crossSessionInbound to "accept": a wake is held for 5 minutes, then lost`,
    );
  const held = parts.length > 0;
  if (unknown.length > 0)
    parts.push(
      `permission mode unknown for ${unknown.join(", ")} (their hook has not recorded it yet)`,
    );
  return {
    tool: "project",
    check: CHECK,
    status: held ? "warn" : "ok",
    ...(parts.length > 0 ? { detail: parts.join("; ") } : {}),
  };
}

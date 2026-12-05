import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { SessionRecord } from "../types.js";

// Claude Code holds a cross-session message to a target that bypasses permission prompts unless
// the sender attests the same mode; pmcp attests none, so only the user's own accept lets it in.
// A project setting cannot accept: it may only be stricter. The hold expires after 5 minutes.
export const BYPASS_MODE = "bypassPermissions";

export type InboundSetting = "accept" | "hold" | "refuse" | "unset" | "invalid";

// crossSessionInbound from the user's Claude settings, the only layer that can accept.
export function userInbound(home: string): InboundSetting {
  let raw: string;
  try {
    raw = readFileSync(join(home, ".claude/settings.json"), "utf8");
  } catch {
    return "unset";
  }
  try {
    const value = (JSON.parse(raw) as Record<string, unknown>)[
      "crossSessionInbound"
    ];
    if (value === undefined) return "unset";
    if (value === "accept" || value === "hold" || value === "refuse")
      return value;
    return "invalid";
  } catch {
    return "invalid";
  }
}

// The permission mode the session's own hook recorded, or undefined when it recorded none.
export function recordedMode(record: SessionRecord): string | undefined {
  const mode = record["permissionMode"];
  return typeof mode === "string" && mode !== "" ? mode : undefined;
}

// Whether a pmcp wake to this Claude session is held for approval instead of starting a turn.
export function wakeHeld(
  record: SessionRecord,
  inbound: InboundSetting,
): boolean {
  if (inbound === "hold" || inbound === "invalid") return true;
  return recordedMode(record) === BYPASS_MODE && inbound !== "accept";
}

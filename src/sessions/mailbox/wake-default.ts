import type { MailboxSettings } from "../types.js";

export interface WakeAsk {
  readonly wake: boolean;
  readonly noWake: boolean;
}

// A message to all is a broadcast and wakes only when asked; any other selector names its
// recipients, and an unwoken idle recipient left most such mail unread for an hour or more.
export function wakeWanted(
  to: readonly string[],
  ask: WakeAsk,
  settings: MailboxSettings,
): boolean {
  if (ask.noWake) return false;
  if (ask.wake || settings.wake === true) return true;
  if (settings.wake === false) return false;
  return !to.includes("all");
}

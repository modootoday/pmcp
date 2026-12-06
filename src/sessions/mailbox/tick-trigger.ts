import type { SessionStore } from "../types.js";
import { owedFollowups } from "./followup-plan.js";
import { firstStepMs, followupOf } from "./followup-settings.js";

export const TICK_EVERY_MS = 60_000;

export type TickStarter = (root: string, stateDir: string) => void;

// Called from the hooks: one stat when not due; at most once a minute per project, and only
// when a step no tick has claimed is owed, it starts a tick and returns.
export function tickIfDue(
  store: SessionStore,
  root: string,
  start: TickStarter,
  now = Date.now(),
): boolean {
  const box = store.mailbox;
  if (!box.settings.enabled) return false;
  const followup = followupOf(box.settings);
  if (firstStepMs(followup) === undefined) return false;
  if (!box.tickDue(TICK_EVERY_MS, now)) return false;
  if (owedFollowups(store, followup, now).next().done) return false;
  start(root, store.dir);
  return true;
}

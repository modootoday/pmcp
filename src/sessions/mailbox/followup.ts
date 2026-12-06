import type { LiveRecord, Message, SessionStore } from "../types.js";
import type { WakeResult } from "../wake/types.js";
import { escalationOf } from "./escalation.js";
import { owedFollowups, type Owed } from "./followup-plan.js";
import { followupOf, type Followup } from "./followup-settings.js";

export { UNMATCHED_KEY } from "./reach-keys.js";

export interface FollowupHooks {
  // Wakes one recipient of a message: wakeSession in production, a stand-in in tests.
  readonly wake: (message: Message, record: LiveRecord) => Promise<WakeResult>;
  // Wakes the recipients of a new escalation notice.
  readonly wakeAll: (message: Message) => Promise<unknown>;
  // Reports a step that failed and will be tried again by a later tick.
  readonly warn: (text: string) => void;
}

export interface FollowupReport {
  readonly rewoken: readonly { id: string; to: string }[];
  readonly escalated: readonly { id: string; to: string; notice: string }[];
}

type Escalated = { id: string; to: string; notice: string };

// A failed send gives the claim back, so the escalation is not lost to one bad write.
async function escalate(
  store: SessionStore,
  hooks: FollowupHooks,
  owed: Owed,
  followup: Followup,
  now: number,
): Promise<Escalated | undefined> {
  const box = store.mailbox;
  const id = owed.message.id;
  if (!box.claim(owed.key, id, "escalated", now)) return undefined;
  let notice: Message;
  try {
    notice = box.send(
      escalationOf(owed.message, owed.entry, followup.escalateTo, now),
    );
  } catch (error) {
    box.unclaim(owed.key, id, "escalated");
    const reason = error instanceof Error ? error.message : String(error);
    box.record("escalate-failed", { id, to: owed.key, error: reason });
    hooks.warn(`could not escalate ${id}: ${reason}`);
    return undefined;
  }
  box.record("escalated", { id, to: owed.key, notice: notice.id });
  await hooks.wakeAll(notice);
  return { id, to: owed.key, notice: notice.id };
}

// One pass over live direct mail: each undelivered recipient is woken once more after
// rewake_after, and its sender and the escalation role hear of it once a rewake_after later.
// Claims are exclusive markers, so concurrent ticks never act twice on one recipient.
export async function followupTick(
  store: SessionStore,
  hooks: FollowupHooks,
  now = Date.now(),
): Promise<FollowupReport> {
  const box = store.mailbox;
  const rewoken: { id: string; to: string }[] = [];
  const escalated: Escalated[] = [];
  if (!box.settings.enabled) return { rewoken, escalated };
  const followup = followupOf(box.settings);
  for (const owed of [...owedFollowups(store, followup, now)]) {
    const id = owed.message.id;
    if (owed.rewake && owed.entry && box.claim(owed.key, id, "rewoken", now)) {
      box.record("rewoken", { id, to: owed.key });
      await hooks.wake(owed.message, owed.entry.record);
      rewoken.push({ id, to: owed.key });
    }
    if (!owed.escalate) continue;
    const done = await escalate(store, hooks, owed, followup, now);
    if (done) escalated.push(done);
  }
  return { rewoken, escalated };
}

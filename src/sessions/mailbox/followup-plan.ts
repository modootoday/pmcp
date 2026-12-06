import type { Mailbox, Message, SessionStore } from "../types.js";
import { isEscalation } from "./escalation.js";
import { firstStepMs, type Followup } from "./followup-settings.js";
import {
  hasMarker,
  rosterOf,
  type Roster,
  type RosterEntry,
} from "./roster.js";
import { ANYONE_KEY, selectorKey, UNMATCHED_KEY } from "./reach-keys.js";
import { selectorsFor, sentByDesk } from "./select.js";

// A follow-up step owed now; entry is absent when no live session matches the message.
export interface Owed {
  readonly message: Message;
  readonly key: string;
  readonly entry?: RosterEntry;
  readonly rewake: boolean;
  readonly escalate: boolean;
}

// A broadcast or a message to all names no one, so nobody is owed a follow-up for it.
export function isDirect(message: Message): boolean {
  if (message.to.includes("all")) return false;
  if (message.broadcastId !== undefined) return false;
  return !isEscalation(message);
}

const ageOf = (message: Message, now: number) =>
  now - Date.parse(message.createdAt);

function rewakes(message: Message, followup: Followup): boolean {
  return followup.rewakeMs > 0 && message.wake !== false;
}

// An alias, role or desk selector is answered once some session it names was shown the
// message, so a restart under the same name is not owed it again, while another selector of
// the same message still is; a session selector is answered per session.
function reached(
  roster: Roster,
  message: Message,
  entry: RosterEntry,
  selectors: readonly string[],
): boolean {
  const id = message.id;
  if (hasMarker(roster, ANYONE_KEY, id, "ack")) return true;
  for (const selector of selectors) {
    if (selector.startsWith("session:")) continue;
    const key = selectorKey(selector);
    if (hasMarker(roster, key, id, "delivered")) return true;
    if (hasMarker(roster, key, id, "ack")) return true;
  }
  const key = entry.recipient.key;
  if (hasMarker(roster, key, message.id, "delivered")) return true;
  if (hasMarker(roster, key, message.id, "ack")) return true;
  return hasMarker(roster, entry.ackKey, message.id, "ack");
}

// Escalation waits a full rewake_after past the rewake, so one pass never does both.
function escalationDue(
  box: Mailbox,
  roster: Roster,
  key: string,
  message: Message,
  followup: Followup,
  now: number,
): boolean {
  if (followup.escalateMs === 0) return false;
  if (ageOf(message, now) < followup.escalateMs) return false;
  if (hasMarker(roster, key, message.id, "escalated")) return false;
  if (!rewakes(message, followup)) return true;
  if (!hasMarker(roster, key, message.id, "rewoken")) return false;
  const rewokenAt = box.claimedAt(key, message.id, "rewoken");
  if (rewokenAt === undefined) return false;
  return now - rewokenAt >= followup.rewakeMs;
}

function* owedFor(
  box: Mailbox,
  roster: Roster,
  message: Message,
  followup: Followup,
  now: number,
): Generator<Owed> {
  let matched = false;
  for (const entry of roster.entries) {
    const selectors = selectorsFor(message, entry.recipient);
    if (selectors.length === 0) continue;
    matched = true;
    if (sentByDesk(message, entry.recipient, entry.desk)) continue;
    if (reached(roster, message, entry, selectors)) continue;
    const key = entry.recipient.key;
    const rewake =
      rewakes(message, followup) &&
      ageOf(message, now) >= followup.rewakeMs &&
      !hasMarker(roster, key, message.id, "rewoken");
    const escalate = escalationDue(box, roster, key, message, followup, now);
    if (rewake || escalate) yield { message, key, entry, rewake, escalate };
  }
  if (matched || roster.reached.has(message.id)) return;
  if (followup.escalateMs === 0) return;
  if (ageOf(message, now) < followup.escalateMs) return;
  if (hasMarker(roster, UNMATCHED_KEY, message.id, "escalated")) return;
  yield { message, key: UNMATCHED_KEY, rewake: false, escalate: true };
}

// Mail younger than the first step is dropped before any session is resolved, so the hooks
// pay for resolution only when something can be owed.
export function* owedFollowups(
  store: SessionStore,
  followup: Followup,
  now: number,
): Generator<Owed> {
  const first = firstStepMs(followup);
  if (first === undefined) return;
  const box = store.mailbox;
  const due = box
    .list(now)
    .filter((message) => isDirect(message) && ageOf(message, now) >= first);
  if (due.length === 0) return;
  const roster = rosterOf(store, now);
  for (const message of due)
    yield* owedFor(box, roster, message, followup, now);
}

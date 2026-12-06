import type { LiveRecord, Recipient, SessionStore } from "../types.js";
import { deskAlias, inboxKey, recipientOfRecord } from "./select.js";

// One live session as the follow-up sees it, resolved once per pass: its recipient, desk
// alias and the shared desk key its acknowledgements may sit under.
export interface RosterEntry {
  readonly record: LiveRecord;
  readonly recipient: Recipient;
  readonly desk: string | undefined;
  readonly ackKey: string;
}

export interface Roster {
  readonly entries: readonly RosterEntry[];
  // Every inbox marker as <key>/<id>.<kind>, read once.
  readonly markers: ReadonlySet<string>;
  // Ids shown or acknowledged under any inbox key.
  readonly reached: ReadonlySet<string>;
}

const REACHED = /^[^/]+\/(.+)\.(?:delivered|ack)$/u;

// Resolving a desk reads checkout files, so each distinct worktree is resolved once.
export function rosterOf(store: SessionStore, now: number): Roster {
  const desks = new Map<string, string | undefined>();
  const deskOf = (worktree: string | undefined) => {
    if (!worktree) return undefined;
    if (!desks.has(worktree)) desks.set(worktree, deskAlias(worktree));
    return desks.get(worktree);
  };
  const entries = store.registry
    .list(now)
    .filter((record) => record.live)
    .map((record) => {
      const recipient = recipientOfRecord(record);
      const desk = deskOf(recipient.worktree);
      const ackKey = desk ? inboxKey({ alias: desk }) : recipient.key;
      return { record, recipient, desk, ackKey };
    });
  const markers = store.mailbox.markers();
  const reached = new Set<string>();
  for (const name of markers) {
    const id = REACHED.exec(name)?.[1];
    if (id) reached.add(id);
  }
  return { entries, markers, reached };
}

export function hasMarker(
  roster: Roster,
  key: string,
  id: string,
  kind: string,
): boolean {
  return roster.markers.has(`${key}/${id}.${kind}`);
}

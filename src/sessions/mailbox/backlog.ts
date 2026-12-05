import type { Message, SessionRecord, SessionStore } from "../types.js";
import { recipientOfRecord } from "./select.js";

// Unread: no hook has shown it to the session yet. Unacknowledged: shown or not, never acked.
export interface Backlog {
  readonly unread: number;
  readonly unacked: number;
  readonly oldestUnreadAt?: string;
  readonly oldestUnackedAt?: string;
}

const oldest = (messages: readonly Message[]) => messages[0]?.createdAt;

export function backlogOf(
  store: SessionStore,
  record: SessionRecord,
  now = Date.now(),
): Backlog {
  const recipient = recipientOfRecord(record);
  const unacked = store.mailbox.inbox(recipient, now);
  const unread = unacked.filter(
    (message) => !store.mailbox.delivered(recipient.key, message.id),
  );
  const unreadAt = oldest(unread);
  const unackedAt = oldest(unacked);
  return {
    unread: unread.length,
    unacked: unacked.length,
    ...(unreadAt ? { oldestUnreadAt: unreadAt } : {}),
    ...(unackedAt ? { oldestUnackedAt: unackedAt } : {}),
  };
}

// 45s, 12m, 3h, 2d: the age of the oldest message, short enough for one status line.
export function ageOf(at: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(at)) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}

// The status line's mail part, or empty when nothing waits.
export function backlogText(backlog: Backlog, now = Date.now()): string {
  if (backlog.unacked === 0) return "";
  const parts: string[] = [];
  if (backlog.oldestUnreadAt)
    parts.push(
      `${backlog.unread} unread (oldest ${ageOf(backlog.oldestUnreadAt, now)})`,
    );
  if (backlog.oldestUnackedAt)
    parts.push(
      `${backlog.unacked} unacked (oldest ${ageOf(backlog.oldestUnackedAt, now)})`,
    );
  return `mail: ${parts.join(", ")}`;
}

import type {
  ArchivedMessage,
  AuditLine,
  Message,
  SessionStore,
} from "../types.js";
import { addressedTo, recipientOfRecord, sentBy } from "./select.js";

export type TargetState =
  "queued" | "deferred" | "held" | "refused" | "woken" | "delivered" | "acked";

// A wake outcome that names where the message now waits; any other outcome leaves it queued.
const WAKE_STATES: ReadonlySet<string> = new Set([
  "deferred",
  "held",
  "refused",
  "woken",
]);

// Where one recipient is with one message, from the audit and the inbox markers.
export interface TargetReceipt {
  readonly key: string;
  readonly state: TargetState;
  readonly wokenAt?: string;
  readonly wake?: string;
  readonly deliveredAt?: string;
  readonly ackedAt?: string;
}

export interface SentReceipt {
  readonly id: string;
  readonly to: readonly string[];
  readonly subject?: string;
  readonly sentAt: string;
  readonly expiredAt?: string;
  readonly targets: readonly TargetReceipt[];
}

interface Draft {
  wokenAt?: string;
  wake?: string;
  deliveredAt?: string;
  ackedAt?: string;
}

const text = (value: unknown) =>
  typeof value === "string" && value !== "" ? value : undefined;

function stateOf(draft: Draft): TargetState {
  if (draft.ackedAt) return "acked";
  if (draft.deliveredAt) return "delivered";
  if (draft.wake && WAKE_STATES.has(draft.wake))
    return draft.wake as TargetState;
  return "queued";
}

// An ack under a shared desk key names the session that made it; credit that session.
function ackKey(line: AuditLine): string | undefined {
  return text(line["session"]) ?? text(line["by"]);
}

function apply(
  drafts: Map<string, Draft>,
  desks: Map<string, string>,
  line: AuditLine,
): void {
  const key = line.event === "acked" ? ackKey(line) : text(line["to"]);
  if (!key) return;
  const by = text(line["by"]);
  if (line.event === "acked" && by && by !== key) desks.set(by, key);
  const draft = drafts.get(key) ?? {};
  drafts.set(key, draft);
  // The latest attempt alone speaks for the target, so its time and outcome go together.
  if (line.event === "woken") {
    draft.wokenAt = line.at;
    draft.wake = text(line["outcome"]) ?? "unknown";
  }
  if (line.event === "delivered") draft.deliveredAt ??= line.at;
  if (line.event === "acked") draft.ackedAt ??= line.at;
}

function receiptOf(
  message: Message | ArchivedMessage,
  lines: readonly AuditLine[],
  store: SessionStore,
  now: number,
): SentReceipt {
  const drafts = new Map<string, Draft>();
  const desks = new Map<string, string>();
  const own = lines.filter((line) => line.id === message.id);
  for (const line of own) apply(drafts, desks, line);
  // Markers outlive an audit that was off; they fill in what the audit lacks.
  for (const marker of store.mailbox.receipts(message.id)) {
    const key = desks.get(marker.key) ?? marker.key;
    const draft = drafts.get(key) ?? {};
    drafts.set(key, draft);
    draft.deliveredAt ??= marker.deliveredAt;
    draft.ackedAt ??= marker.ackedAt;
  }
  const expiredAt = own.find((line) => line.event === "expired")?.at;
  // A live addressee with nothing recorded yet is still a target: it has not seen the message.
  if (!expiredAt && Date.parse(message.expiresAt) > now)
    for (const record of store.registry.list(now)) {
      if (!record.live) continue;
      const recipient = recipientOfRecord(record);
      if (!addressedTo(message, recipient) || sentBy(message, recipient))
        continue;
      if (!drafts.has(recipient.key)) drafts.set(recipient.key, {});
    }
  const targets = [...drafts.entries()].map(([key, draft]) => ({
    key,
    state: stateOf(draft),
    ...(draft.wokenAt ? { wokenAt: draft.wokenAt } : {}),
    ...(draft.wake ? { wake: draft.wake } : {}),
    ...(draft.deliveredAt ? { deliveredAt: draft.deliveredAt } : {}),
    ...(draft.ackedAt ? { ackedAt: draft.ackedAt } : {}),
  }));
  return {
    id: message.id,
    to: message.to,
    ...(message.subject ? { subject: message.subject } : {}),
    sentAt: message.createdAt,
    ...(expiredAt ? { expiredAt } : {}),
    targets,
  };
}

// Receipts for the given sent messages, oldest first, read in one pass over the audit.
export function sentReceipts(
  store: SessionStore,
  messages: readonly (Message | ArchivedMessage)[],
  now = Date.now(),
): SentReceipt[] {
  const lines = store.mailbox.history(
    new Set(messages.map((message) => message.id)),
  );
  return messages.map((message) => receiptOf(message, lines, store, now));
}

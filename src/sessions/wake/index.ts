import { addressedTo, recipientOfRecord, sentBy } from "../mailbox/select.js";
import type { LiveRecord, Message, SessionStore } from "../types.js";
import { ptyRef } from "./pty-ref.js";
import type { Transport, WakeEnv, WakeResult } from "./types.js";

export type { WakeResult } from "./types.js";

// Outside pmcp-pty, Claude's inbox and opencode's server can start a turn in an idle session;
// every other runtime keeps next-event delivery. Transports load only to send; probe.ts
// answers whether a session is wakeable without them.
const TRANSPORTS: Readonly<Record<string, () => Promise<Transport>>> = {
  claude: async () => (await import("./claude.js")).claudeInbox,
  opencode: async () => (await import("./opencode.js")).opencodeServer,
};

// The short note a woken session reads; the bodies stay in the mailbox for its hooks to deliver.
export function wakeText(
  session: string,
  mail: readonly Message[],
  pmcp = "pmcp",
): string {
  const subjects = mail.map((message) => message.subject).filter(Boolean);
  const about = subjects.length > 0 ? ` (${subjects.join("; ")})` : "";
  // One exact command, so a woken runtime runs it instead of searching for how to read mail.
  return `pmcp mail: ${mail.length} new message(s) for you${about}. Run exactly this one command and follow what it prints, nothing else first: ${pmcp} sessions inbox --session ${session}`;
}

const NONE =
  "no wake transport for this runtime; the mail arrives at its next event";

const BUSY =
  "busy in a turn: not interrupted; its hooks deliver the mail at its next event";
const BUSY_FRESH_MS = 10 * 60_000;

// An interrupted turn sends no Stop, so working without a hook event for ten minutes is
// treated as idle; otherwise such a session would never be woken again.
export function busy(record: LiveRecord, now = Date.now()): boolean {
  if (record.status !== "working") return false;
  const beat = Date.parse(record.updatedAt ?? "");
  return Number.isFinite(beat) && now - beat < BUSY_FRESH_MS;
}

// A session hosted by pmcp-pty is reached only through its host, which picks the channel and
// defers a busy target itself; outside it a working session gets no post, so no turn is cut in.
async function wakeOne(
  record: LiveRecord,
  text: string,
  context: WakeEnv,
): Promise<WakeResult> {
  if (ptyRef(record))
    return (await import("./pty.js")).ptyTurn(record, text, context);
  if (busy(record))
    return {
      session: record.session,
      runtime: record.runtime ?? "unknown",
      outcome: "deferred",
      detail: BUSY,
    };
  const load = TRANSPORTS[record.runtime ?? ""];
  if (load) return (await load()).wake(record, text, context);
  const runtime = record.runtime ?? "unknown";
  return {
    session: record.session,
    runtime,
    outcome: "not-wakeable",
    detail: NONE,
  };
}

// Wakes one live recipient of the message and records the attempt as a woken audit line.
export async function wakeSession(
  store: SessionStore,
  message: Message,
  record: LiveRecord,
  context: WakeEnv,
): Promise<WakeResult> {
  const recipient = recipientOfRecord(record);
  const mail = store.mailbox.inbox(recipient);
  const text = wakeText(record.session, mail, context.pmcp);
  const result = await wakeOne(record, text, context);
  const receipt = (result.receipt?.["receipt"] ?? {}) as Record<
    string,
    unknown
  >;
  store.mailbox.record("woken", {
    id: message.id,
    to: recipient.key,
    outcome: result.outcome,
    transport: result.transport ?? null,
    ...(receipt["channel"] ? { channel: receipt["channel"] } : {}),
    detail: result.detail,
  });
  return result;
}

// Wakes each live session the message is addressed to, once, and records each attempt.
export async function wakeRecipients(
  store: SessionStore,
  message: Message,
  context: WakeEnv,
): Promise<WakeResult[]> {
  const results: WakeResult[] = [];
  for (const record of store.registry.list().filter((entry) => entry.live)) {
    const recipient = recipientOfRecord(record);
    if (!addressedTo(message, recipient) || sentBy(message, recipient))
      continue;
    results.push(await wakeSession(store, message, record, context));
  }
  return results;
}

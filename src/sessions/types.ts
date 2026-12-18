// Preserve state field names so existing coordination readers remain compatible.

export interface TouchedPath {
  readonly path: string;
  readonly at: string;
}

export interface SessionRecord {
  readonly session: string;
  readonly startedAt?: string;

  readonly updatedAt?: string;
  readonly pid?: number;
  readonly runtime?: string;
  readonly alias?: string;
  readonly cwd?: string;
  readonly worktree?: string;
  readonly branch?: string;
  readonly lane?: string;
  readonly status?: "idle" | "working" | "waiting";
  readonly waiting?: string;
  readonly source?: string;
  readonly lastAction?: string;
  readonly lastMessage?: string;
  readonly seenBroadcast?: string;
  readonly stopNoticeTurn?: string;
  readonly sharedRoot?: string;
  readonly sharedTouched?: readonly TouchedPath[];
  readonly sharedEditNoticed?: boolean;
  readonly sharedNoticed?: string;
  readonly sharedWarned?: boolean;
  readonly [key: string]: unknown;
}

export interface LiveRecord extends SessionRecord {
  readonly live: boolean;
}

export interface Pause {
  readonly by: string;
  readonly reason: string;
  readonly since: string;
}

export interface Lease {
  readonly pid: number;
  readonly subject: string;
  readonly cwd?: string;
  readonly since: string;
}

export interface Broadcast {
  readonly id: string;
  readonly by: string;
  readonly text: string;
  readonly since: string;
}

export interface SessionStore {
  readonly dir: string;
  readonly registry: {
    get(session: string): SessionRecord | null;

    upsert(
      session: string,
      fields: Partial<SessionRecord>,
    ): SessionRecord | null;
    list(now?: number): LiveRecord[];
    remove(session: string): void;

    sweep(now?: number): number;
  };
  readonly pause: {
    read(): Pause | null;
    write(pause: { by: string; reason: string } | null): void;
  };
  readonly leases: {
    read(name: string): Lease | null;
    take(
      name: string,
      lease: { subject: string; cwd?: string; pid?: number },
    ): boolean;
    release(name: string, pid?: number): void;
  };
  readonly broadcast: {
    list(): Broadcast[];

    unseen(session: string): Broadcast[];
    post(broadcast: { by: string; text: string }): Broadcast;
    clear(): void;
  };
  readonly mailbox: Mailbox;
}

export interface MessageFrom {
  readonly session?: string;
  readonly alias?: string;
  readonly desk?: string;
}

// One file per message, never rewritten; acks and deliveries are separate markers.
export interface Message {
  readonly id: string;
  readonly from: MessageFrom;
  // Selectors: all, session:<id>, alias:<name>, role:<name>, worktree:<path> (alias desk:<path>).
  readonly to: readonly string[];
  readonly subject?: string;
  readonly body: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly replyTo?: string;
  readonly once: boolean;
  // Set when the message carries a broadcast, so broadcast.json readers stay in step.
  readonly broadcastId?: string;
  // Set only when the send did not wake, such as --no-wake; the follow-up then never rewakes.
  readonly wake?: false;
  // Set by the follow-up on its own notices alone, so it never follows them up in turn.
  readonly kind?: "escalation";
}

export interface ArchivedMessage extends Message {
  readonly archivedAt: string;
  readonly ackedBy?: readonly string[];
}

export interface Recipient {
  // The inbox key: a session id, or @<alias> for someone outside a session.
  readonly key: string;
  readonly session?: string;
  readonly alias?: string;
  readonly roles?: readonly string[];
  readonly worktree?: string;
  // When the session started: a broadcast to all sent before then is not for it.
  readonly since?: string;
}

export interface Receipt {
  readonly key: string;
  readonly deliveredAt?: string;
  readonly ackedAt?: string;
}

export interface MailboxSettings {
  readonly enabled: boolean;
  readonly ttlMinutes: number;
  readonly maxDelivered: number;
  readonly audit: boolean;
  // Days to retain expired messages in archive/YYYY-MM.jsonl (0 disables; default 30).
  readonly archiveDays?: number;
  // true wakes on every send, broadcasts too; false stops the default wake of direct messages.
  readonly wake?: boolean;
  // Minutes until an undelivered direct message is woken once more (0 disables; default 5).
  readonly rewakeAfter?: number;
  // Minutes until the sender and the escalation role hear of it (0 disables; default 30).
  readonly escalateAfter?: number;
  // The role that hears of undelivered mail besides its sender (default orchestrator).
  readonly escalateTo?: string;
}

export type FollowupEvent = "rewoken" | "escalated";

// One line of messages.jsonl: when, which event (sent, woken, delivered, acked, expired, ...).
export interface AuditLine {
  readonly at: string;
  readonly event: string;
  readonly id?: string;
  readonly [field: string]: unknown;
}

export interface SendInput {
  readonly from: MessageFrom;
  readonly to: readonly string[];
  readonly body: string;
  readonly subject?: string;
  readonly ttlMinutes?: number;
  readonly replyTo?: string;
  readonly once?: boolean;
  readonly broadcastId?: string;
  readonly wake?: false;
  readonly kind?: "escalation";
}

export interface Mailbox {
  readonly settings: MailboxSettings;
  send(input: SendInput): Message;
  get(id: string): Message | null;
  // Look up a message by id across live messages and archived history.
  find(id: string): Message | ArchivedMessage | null;
  // Unexpired messages, oldest first.
  list(now?: number): Message[];
  // Live, expired-unswept, and archived messages merged by id, oldest first.
  stored(): (Message | ArchivedMessage)[];
  // Unexpired, unacked messages addressed to the recipient and not sent by it.
  inbox(recipient: Recipient, now?: number): Message[];
  delivered(key: string, id: string): boolean;
  // With the recipient, also marks the non-session selectors that name it as answered.
  markDelivered(
    key: string,
    ids: readonly string[],
    recipient?: Recipient,
  ): void;
  acked(key: string, id: string): boolean;
  // Checks session key, durable linked-worktree desk key, and archived ackedBy records.
  ackedFor(
    recipient: Recipient,
    id: string,
    message?: Message | ArchivedMessage,
  ): boolean;
  // session names who acknowledged when the key is a shared desk key; it goes to the audit only.
  // With neither session nor recipient (the operator) it ends the follow-up for everyone; with a
  // session and the recipient it marks the non-session selectors that name it.
  ack(
    key: string,
    ids: readonly string[],
    session?: string,
    recipient?: Recipient,
  ): string[];
  // Per inbox key that holds a marker for the message: when it was delivered and acknowledged.
  receipts(id: string): Receipt[];
  // Messages addressed to the recipient that it acknowledged at or after the given time.
  readSince(recipient: Recipient, since: number, now?: number): Message[];
  withdraw(match: (message: Message) => boolean): number;
  sweep(now?: number): number;
  // Appends an audit line for something done outside the store, such as a wake.
  record(event: string, fields: Readonly<Record<string, unknown>>): void;
  // The audit lines about these message ids, oldest first; empty when the audit is off.
  history(ids: ReadonlySet<string>): AuditLine[];
  // True for the one caller that first claims this follow-up for this key and message; the
  // claim is dated at, so a later step can tell how long ago it happened.
  claim(key: string, id: string, event: FollowupEvent, at?: number): boolean;
  // When the claim was made, or undefined when there is none.
  claimedAt(key: string, id: string, event: FollowupEvent): number | undefined;
  // Withdraws a claim whose step failed, so a later tick tries again.
  unclaim(key: string, id: string, event: FollowupEvent): void;
  // Every marker as <key>/<id>.<kind>, read in one pass over the inbox directories.
  markers(): ReadonlySet<string>;
  // True at most once per interval across processes; the caller then runs the follow-up tick.
  tickDue(everyMs: number, now?: number): boolean;
}

import { readFileSync } from "node:fs";
import { homedir } from "node:os";

import {
  ArgumentError,
  many,
  one,
  type CommandContext,
} from "../../cli/command.js";
import { inferSession } from "../identity.js";
import { ancestors } from "../liveness.js";
import {
  ackKeyOf,
  addressedTo,
  deskAlias,
  inboxKey,
  mailWorktree,
  normalizeSelector,
  recipientOfRecord,
  selectorsFor,
  sentBy,
} from "../mailbox/select.js";
import {
  AddressError,
  resolveSessionIds,
  SHORT_ID,
} from "../mailbox/address.js";
import { wakeWanted } from "../mailbox/wake-default.js";
import { isOperator } from "../operator-cli.js";
import { pmcpCommand } from "../projector-cli.js";
import type {
  ArchivedMessage,
  Message,
  Recipient,
  SessionStore,
} from "../types.js";
import { wakeRecipients } from "../wake/index.js";
import { READ_WINDOW_MS, readHint, receiptLine } from "./mailbox-receipts.js";
import { storeFrom } from "./verbs.js";

const OPERATOR = "operator";

export function mailboxOf(context: CommandContext): SessionStore {
  const { store } = storeFrom(context);
  if (!store.mailbox.settings.enabled)
    throw new ArgumentError(
      "the mailbox is off; declare [sessions.mailbox] in pmcp.toml",
    );
  return store;
}

// --session, else --by, else the session this command runs inside, else the operator, who must
// pass the operator check: inside a runtime whose session cannot be found, ask for --session.
function sessionOf(
  context: CommandContext,
  store: SessionStore,
): string | undefined {
  const given = one(context.args, "session");
  if (given || one(context.args, "by")) return given;
  const found = inferSession(context.env, store.registry.list(), ancestors());
  if (!found.session && found.runtime)
    throw new ArgumentError(
      `running inside ${found.runtime} but its session is unknown; pass --session <id> (the id is in the mailbox notice) or --by <name>`,
    );
  return found.session;
}

function aliasOf(
  context: CommandContext,
  session: string | undefined,
  own: string | undefined,
): string | undefined {
  const by = one(context.args, "by");
  if (by !== undefined && by !== OPERATOR) return by;
  if (by === undefined && (session || own)) return own;
  if (isOperator(context)) return OPERATOR;
  throw new ArgumentError(
    by === OPERATOR
      ? "--by operator is for the operator's own terminal; name yourself with --by <name>"
      : "say who you are with --session <id> or --by <name>: no agent session or operator terminal was found",
  );
}

export function caller(
  context: CommandContext,
  store: SessionStore,
): Recipient {
  const session = sessionOf(context, store);
  const record = session ? store.registry.get(session) : null;
  const desk = deskAlias(record?.worktree);
  const alias = aliasOf(context, session, record?.alias ?? desk);
  const roles = Array.isArray(record?.["roles"])
    ? (record["roles"] as string[])
    : [];
  return {
    key: inboxKey({
      ...(session ? { session } : {}),
      ...(alias ? { alias } : {}),
    }),
    ...(session ? { session } : {}),
    ...(alias ? { alias } : {}),
    roles,
    ...(record?.worktree ? { worktree: mailWorktree(record.worktree) } : {}),
    ...(record?.startedAt ? { since: record.startedAt } : {}),
  };
}

// The body is the words after the verb (and id), or stdin when given as -.
function bodyOf(context: CommandContext, skip: number): string {
  const words = context.args.positional.slice(skip);
  const body = (
    words.length === 1 && words[0] === "-"
      ? readFileSync(0, "utf8")
      : words.join(" ")
  ).trim();
  if (!body)
    throw new ArgumentError("the message needs a body (words, or - for stdin)");
  return body;
}

function ttlOf(context: CommandContext): number | undefined {
  const raw = one(context.args, "ttl");
  if (raw === undefined) return undefined;
  const minutes = Number(raw);
  if (!Number.isSafeInteger(minutes) || minutes <= 0)
    throw new ArgumentError("--ttl takes a positive number of minutes");
  return minutes;
}

function print(context: CommandContext, value: unknown, line: string): void {
  if (context.args.flags.has("json"))
    context.ui.data(`${JSON.stringify(value, null, 2)}\n`);
  else context.ui.results.line(line);
}

// skip is how many leading words are the verb (and the id for reply), not the body.
async function sent(
  context: CommandContext,
  store: SessionStore,
  to: string[],
  skip: number,
  replyTo?: string,
): Promise<number> {
  const ask = {
    wake: context.args.flags.has("wake"),
    noWake: context.args.flags.has("no-wake"),
  };
  if (ask.wake && ask.noWake)
    throw new ArgumentError("choose one of --wake and --no-wake");
  const me = caller(context, store);
  const desk = deskAlias(me.worktree);
  const subject = one(context.args, "subject");
  const ttlMinutes = ttlOf(context);
  const wanted = wakeWanted(to, ask, store.mailbox.settings);
  const message = store.mailbox.send({
    from: {
      ...(me.session ? { session: me.session } : {}),
      ...(me.alias ? { alias: me.alias } : {}),
      ...(desk ? { desk } : {}),
    },
    to,
    body: bodyOf(context, skip),
    ...(subject ? { subject } : {}),
    ...(ttlMinutes ? { ttlMinutes } : {}),
    ...(replyTo ? { replyTo } : {}),
    once: context.args.flags.has("once"),
    ...(wanted ? {} : { wake: false as const }),
  });
  const home = context.env["HOME"] ?? homedir();
  const woken = wanted
    ? await wakeRecipients(store, message, {
        home,
        env: context.env,
        pmcp: pmcpCommand(
          storeFrom(context).root,
          store.dir,
          context.env["PATH"],
        ),
      })
    : [];
  // send --json keeps its old shape: wake is the list of results, absent when nothing woke.
  const { wake: _stored, ...shown } = message;
  const unmatched =
    replyTo === undefined ? unmatchedInfo(store, message, to) : null;
  const lines = woken.map(
    (result) =>
      `wake ${result.session.slice(0, 8)} (${result.runtime}) via ${result.transport ?? "none"}: ${result.outcome}; ${result.detail}`,
  );
  const noticeLines =
    unmatched && unmatched.unmatchedSelectors.length > 0
      ? unmatched.unmatchedSelectors.map((selector) =>
          unmatched.knownLive.length > 0
            ? `no live session holds ${selector}; it waits in the queue (known: ${unmatched.knownLive.join(", ")})`
            : `no live session holds ${selector}; it waits in the queue`,
        )
      : [];
  print(
    context,
    {
      ...shown,
      ...(wanted ? { wake: woken } : {}),
      ...(unmatched && unmatched.unmatchedSelectors.length > 0
        ? { unmatchedSelectors: unmatched.unmatchedSelectors }
        : {}),
    },
    [
      `sent ${message.id} to ${message.to.join(", ")}`,
      ...lines,
      ...noticeLines,
    ].join("\n"),
  );
  return 0;
}

function unmatchedInfo(
  store: SessionStore,
  message: Message,
  selectors: readonly string[],
): { unmatchedSelectors: string[]; knownLive: string[] } {
  const live = store.registry
    .list()
    .filter((entry) => entry.live)
    .map((entry) => ({ entry, recipient: recipientOfRecord(entry) }))
    .filter(({ recipient }) => !sentBy(message, recipient));
  const unmatchedSelectors = selectors.filter(
    (selector) =>
      !live.some(
        ({ recipient }) =>
          selectorsFor({ ...message, to: [selector] }, recipient).length > 0,
      ),
  );
  const knownLive = live.map(({ entry, recipient }) =>
    recipient.alias
      ? `alias:${recipient.alias}`
      : `session:${entry.session.slice(0, 8)}`,
  );
  return { unmatchedSelectors, knownLive };
}

function rejectSpilledSelectors(
  context: CommandContext,
  store: SessionStore,
): void {
  const words = context.args.positional.slice(1);
  if (words.length < 2) return;
  const records = store.registry.list();
  const aliases = new Set(
    records.flatMap((record) =>
      [record.alias, deskAlias(record.worktree)].filter(
        (v): v is string => !!v,
      ),
    ),
  );
  for (const token of words.slice(0, -1)) {
    const isExplicit =
      token === "all" ||
      /^(?:session|alias|role|worktree|desk):.+$/u.test(token);
    const isSessionPrefix =
      SHORT_ID.test(token) &&
      records.some((record) => record.session.startsWith(token));
    if (isExplicit || isSessionPrefix || aliases.has(token)) {
      throw new ArgumentError(
        `repeat --to before each recipient; unexpected recipient ${JSON.stringify(token)} in message body`,
      );
    }
  }
}

export function send(context: CommandContext): Promise<number> {
  const store = mailboxOf(context);
  const to = addressed(many(context.args, "to"), store).map((selector) =>
    normalizeSelector(selector, context.cwd),
  );
  if (to.length === 0)
    throw new ArgumentError("pmcp sessions send needs --to <selector>");
  rejectSpilledSelectors(context, store);
  return sent(context, store, to, 1, one(context.args, "reply-to"));
}

function addressed(
  selectors: readonly string[],
  store: SessionStore,
): string[] {
  try {
    return resolveSessionIds(selectors, store.registry.list());
  } catch (error) {
    if (error instanceof AddressError) throw new ArgumentError(error.message);
    throw error;
  }
}

export function reply(context: CommandContext): Promise<number> {
  const store = mailboxOf(context);
  const id = context.args.positional[1];
  const original = id ? store.mailbox.find(id) : null;
  if (!original) throw new ArgumentError(`no message ${id ?? ""} to reply to`);
  const { session, alias, desk } = original.from;
  const fromRecord = session ? store.registry.get(session) : null;
  const targetDesk = desk ?? deskAlias(fromRecord?.worktree);
  const to = targetDesk
    ? [`alias:${targetDesk}`]
    : session
      ? [`session:${session}`]
      : [`alias:${alias ?? "operator"}`];
  return sent(context, store, to, 2, original.id);
}

const sender = (message: Message) =>
  message.from.alias ?? message.from.session?.slice(0, 8) ?? "unknown";

export function limitOf(context: CommandContext): number | undefined {
  const raw = one(context.args, "limit");
  if (raw === undefined) return undefined;
  const count = Number(raw);
  if (!Number.isSafeInteger(count) || count <= 0)
    throw new ArgumentError("--limit takes a positive integer");
  return count;
}

function threadOf<T extends Message>(messages: readonly T[], id: string): T[] {
  const byId = new Map(messages.map((message) => [message.id, message]));
  const start = byId.get(id);
  if (!start) return [];
  let root = start;
  const seen = new Set<string>([root.id]);
  while (root.replyTo && !seen.has(root.replyTo)) {
    const parent = byId.get(root.replyTo);
    if (!parent) break;
    seen.add(parent.id);
    root = parent;
  }
  const children = new Map<string, T[]>();
  for (const message of messages) {
    if (!message.replyTo) continue;
    const list = children.get(message.replyTo) ?? [];
    list.push(message);
    children.set(message.replyTo, list);
  }
  const thread: T[] = [];
  const queue: T[] = [root];
  const visited = new Set<string>([root.id]);
  while (queue.length > 0) {
    const current = queue.shift()!;
    thread.push(current);
    for (const child of children.get(current.id) ?? []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      queue.push(child);
    }
  }
  return thread.sort((a, b) => a.id.localeCompare(b.id));
}

export function inbox(context: CommandContext): number {
  const store = mailboxOf(context);
  const me = caller(context, store);
  const all = context.args.flags.has("all");
  const history = context.args.flags.has("history");
  const sentOnly = context.args.flags.has("sent");
  const threadId = one(context.args, "thread");
  const modes = [all, history, sentOnly, threadId !== undefined].filter(
    Boolean,
  ).length;
  if (modes > 1)
    throw new ArgumentError(
      "choose at most one of --all, --history, --sent, --thread",
    );
  const limit = limitOf(context);

  let messages: (Message | ArchivedMessage)[];
  if (all) messages = store.mailbox.list();
  else if (history)
    messages = store.mailbox
      .stored()
      .filter((message) => addressedTo(message, me) && !sentBy(message, me));
  else if (sentOnly)
    messages = store.mailbox.stored().filter((message) => sentBy(message, me));
  else if (threadId !== undefined) {
    messages = threadOf(store.mailbox.stored(), threadId);
    if (messages.length === 0)
      throw new ArgumentError(`no message ${threadId} found`);
  } else messages = store.mailbox.inbox(me);

  if (limit !== undefined) messages = messages.slice(-limit);
  const myKeys = [me.key, ackKeyOf(me)];
  const rows = messages.map((message) => {
    const { ackedBy: _ackedBy, ...rest } = message as ArchivedMessage;
    const receipts = store.mailbox.receipts(message.id);
    const readAt = receipts.find(
      (receipt) => myKeys.includes(receipt.key) && receipt.ackedAt,
    )?.ackedAt;
    return {
      ...rest,
      acked: store.mailbox.ackedFor(me, message.id, message),
      ...(readAt ? { readAt } : {}),
      ...(sentOnly ? { receipts } : {}),
    };
  });
  if (context.args.flags.has("json")) {
    context.ui.data(`${JSON.stringify(rows, null, 2)}\n`);
    return 0;
  }
  if (rows.length === 0) context.ui.results.line("no messages");
  const plain = modes === 0;
  const hint = plain
    ? readHint(store.mailbox.readSince(me, Date.now() - READ_WINDOW_MS).length)
    : undefined;
  const showState = history || all || threadId !== undefined;
  for (const row of rows) {
    const isArchived = "archivedAt" in row && Boolean(row.archivedAt);
    const read = row.readAt ? `read ${row.readAt}` : "read";
    const state = showState
      ? ` [${row.acked ? read : "unread"}${isArchived ? ", archived" : ""}]`
      : isArchived
        ? " [archived]"
        : "";
    const reply =
      threadId !== undefined && row.replyTo ? ` (re ${row.replyTo})` : "";
    const subject = row.subject ? ` (${row.subject})` : "";
    const once = row.once ? " [once]" : "";
    context.ui.results.line(
      `${row.id}${state} from ${sender(row)} to ${row.to.join(", ")}${reply}${subject}${once}: ${row.body}`,
    );
    if (row.receipts) context.ui.results.line(receiptLine(row.receipts));
  }
  if (hint) context.ui.results.line(hint);
  return 0;
}

export function ack(context: CommandContext): number {
  const store = mailboxOf(context);
  const ids = context.args.positional.slice(1);
  if (ids.length === 0)
    throw new ArgumentError("pmcp sessions ack needs message ids");
  const me = caller(context, store);
  const operator = !me.session && me.alias === OPERATOR;
  const done = store.mailbox.ack(
    ackKeyOf(me),
    ids,
    me.session,
    operator ? undefined : me,
  );
  const missing = ids.filter((id) => !done.includes(id));
  print(
    context,
    { acked: done, missing },
    `acknowledged ${done.length}${missing.length ? `; unknown: ${missing.join(", ")}` : ""}`,
  );
  return missing.length > 0 ? 1 : 0;
}

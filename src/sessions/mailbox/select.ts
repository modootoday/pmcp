import { basename, resolve } from "node:path";

import { checkoutOf, outerCheckoutOf } from "../checkout.js";
import type { Message, Recipient, SessionRecord } from "../types.js";

const LINKED_WORKTREE =
  /(?:^|[/\\])\.claude[/\\]worktrees[/\\]([^/\\]+)[/\\]?$/u;

// worktree:<path> names a linked worktree; desk:<path> is its older spelling and still works.
const KINDS = ["session", "alias", "role", "worktree", "desk"] as const;
const isWorktree = (kind: string) => kind === "worktree" || kind === "desk";

// Selectors name who a message is for; anything else is refused when it is sent.
export function checkSelector(selector: string): string {
  if (selector === "all") return selector;
  const [kind, value] = splitSelector(selector);
  if (!(KINDS as readonly string[]).includes(kind) || !value)
    throw new Error(
      `--to ${selector}: use all, session:<id>, alias:<name>, role:<name>, worktree:<path> or a recorded session's id as pmcp sessions status prints it`,
    );
  return selector;
}

function splitSelector(selector: string): [string, string] {
  const at = selector.indexOf(":");
  if (at < 0) return [selector, ""];
  return [selector.slice(0, at), selector.slice(at + 1)];
}

// A worktree is named by its path when sent from the CLI, so relative paths are fixed then.
export function normalizeSelector(selector: string, cwd: string): string {
  const [kind, value] = splitSelector(checkSelector(selector));
  return isWorktree(kind) ? `${kind}:${resolve(cwd, value)}` : selector;
}

function matches(selector: string, recipient: Recipient): boolean {
  if (selector === "all") return true;
  const [kind, value] = splitSelector(selector);
  if (kind === "session")
    return !!recipient.session && recipient.session.startsWith(value);
  if (kind === "alias")
    return (
      recipient.alias === value ||
      (!!recipient.worktree && basename(recipient.worktree) === value)
    );
  if (kind === "role") return (recipient.roles ?? []).includes(value);
  if (!isWorktree(kind) || !recipient.worktree) return false;
  return recipient.worktree === value || basename(recipient.worktree) === value;
}

// A broadcast is news for the sessions running when it was sent; a session that starts later
// would otherwise answer old broadcasts before its first prompt (grok did, live).
function before(message: Message, recipient: Recipient): boolean {
  if (!recipient.since) return false;
  return Date.parse(message.createdAt) < Date.parse(recipient.since);
}

// The selectors of the message that name this recipient.
export function selectorsFor(message: Message, recipient: Recipient): string[] {
  return message.to.filter(
    (selector) =>
      matches(selector, recipient) &&
      !(selector === "all" && before(message, recipient)),
  );
}

export function addressedTo(message: Message, recipient: Recipient): boolean {
  return selectorsFor(message, recipient).length > 0;
}

// The registry records the checkout of the session's cwd, which is a submodule while the
// session works inside one; mail goes by the desk around it.
export function mailWorktree(worktree?: string): string | undefined {
  if (!worktree) return undefined;
  return outerCheckoutOf(worktree)?.root ?? worktree;
}

// Durable desk name for a linked worktree; undefined for the main checkout.
export function deskAlias(worktree?: string): string | undefined {
  const desk = mailWorktree(worktree);
  if (!desk) return undefined;
  const named = LINKED_WORKTREE.exec(desk)?.[1];
  if (named) return named;
  const checkout = checkoutOf(desk);
  if (checkout && !checkout.main) return basename(checkout.root);
  return undefined;
}

// The sender never receives its own message, even one sent to all.
export function sentBy(message: Message, recipient: Recipient): boolean {
  return sentByDesk(message, recipient, deskAlias(recipient.worktree));
}

// sentBy with the recipient's desk alias already known, for callers that ask many times.
export function sentByDesk(
  message: Message,
  recipient: Recipient,
  recipientDesk: string | undefined,
): boolean {
  const { session, alias, desk } = message.from;
  if (session && session === recipient.session) return true;
  if (alias && recipient.session) {
    const bare = alias.replace(/^session:/u, "");
    if (bare && recipient.session.startsWith(bare)) return true;
  }
  if (desk && (desk === recipientDesk || desk === recipient.alias)) return true;
  return !!alias && (alias === recipient.alias || alias === recipientDesk);
}

// Inbox directory name: session ids are already safe; an alias is prefixed with @.
export function inboxKey(recipient: { session?: string; alias?: string }) {
  if (recipient.session) return recipient.session.replace(/[^\w-]/gu, "_");
  return `@${(recipient.alias ?? "operator").replace(/[^\w.-]/gu, "_")}`;
}

// The recipient a registry record stands for, as wakes, status and receipts see it.
export function recipientOfRecord(record: SessionRecord): Recipient {
  const roles = Array.isArray(record["roles"])
    ? (record["roles"] as string[])
    : [];
  return {
    key: inboxKey({ session: record.session }),
    session: record.session,
    ...(record.alias ? { alias: record.alias } : {}),
    roles,
    ...(record.worktree ? { worktree: mailWorktree(record.worktree) } : {}),
    ...(record.startedAt ? { since: record.startedAt } : {}),
  };
}

// Linked worktrees share one durable ack key across runtime swaps.
export function ackKeyOf(recipient: {
  key: string;
  worktree?: string;
}): string {
  const desk = deskAlias(recipient.worktree);
  return desk ? inboxKey({ alias: desk }) : recipient.key;
}

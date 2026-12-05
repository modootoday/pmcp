import { ArgumentError, type CommandContext } from "../../cli/command.js";
import { sentBy } from "../mailbox/select.js";
import {
  sentReceipts,
  type SentReceipt,
  type TargetReceipt,
} from "../mailbox/tracking.js";
import type { ArchivedMessage, Message } from "../types.js";
import { caller, limitOf, mailboxOf } from "./mailbox.js";

const DEFAULT_LIMIT = 20;

const shortKey = (key: string) => (key.startsWith("@") ? key : key.slice(0, 8));

function targetLine(target: TargetReceipt): string {
  const times: string[] = [];
  if (target.wokenAt) {
    const label = target.wake === "woken" ? "woken" : `wake ${target.wake}`;
    times.push(`${label} ${target.wokenAt}`);
  }
  if (target.deliveredAt) times.push(`delivered ${target.deliveredAt}`);
  if (target.ackedAt) times.push(`acked ${target.ackedAt}`);
  const detail = times.length > 0 ? `: ${times.join(", ")}` : "";
  return `  ${shortKey(target.key)} ${target.state}${detail}`;
}

function lines(receipt: SentReceipt): string[] {
  const subject = receipt.subject ? ` (${receipt.subject})` : "";
  const expired = receipt.expiredAt ? `, expired ${receipt.expiredAt}` : "";
  const head = `${receipt.id} to ${receipt.to.join(", ")}${subject} sent ${receipt.sentAt}${expired}`;
  if (receipt.targets.length === 0)
    return [head, "  queued: no live recipient yet"];
  return [head, ...receipt.targets.map(targetLine)];
}

// pmcp sessions sent [<id>]: where each recipient is with the messages you sent.
export function sent(context: CommandContext): number {
  const store = mailboxOf(context);
  const id = context.args.positional[1];
  let messages: (Message | ArchivedMessage)[];
  if (id !== undefined) {
    const found = store.mailbox.find(id);
    if (!found) throw new ArgumentError(`no message ${id} found`);
    messages = [found];
  } else {
    const me = caller(context, store);
    const mine = store.mailbox
      .stored()
      .filter((message) => sentBy(message, me));
    messages = mine.slice(-(limitOf(context) ?? DEFAULT_LIMIT));
  }
  const receipts = sentReceipts(store, messages);
  if (context.args.flags.has("json")) {
    context.ui.data(`${JSON.stringify(receipts, null, 2)}\n`);
    return 0;
  }
  if (receipts.length === 0) context.ui.results.line("no sent messages");
  for (const receipt of receipts)
    for (const line of lines(receipt)) context.ui.results.line(line);
  return 0;
}

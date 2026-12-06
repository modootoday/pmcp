import type { Message, SendInput } from "../types.js";
import { ageOf } from "./backlog.js";
import type { RosterEntry } from "./roster.js";

// The space keeps it from ever equalling a session alias or desk name, so the notice cannot
// count as sent by the session that should receive it.
const FROM = "pmcp mailbox";
const SUBJECT = "undelivered mail";

// The tick never follows up its own notices, so an undelivered notice cannot breed another.
export function isEscalation(message: Message): boolean {
  return message.kind === "escalation";
}

function targetName(entry: RosterEntry): string {
  const short = entry.record.session.slice(0, 8);
  const name = entry.record.alias ?? entry.desk;
  if (!name) return short;
  return `${name} (${short})`;
}

function senderName(message: Message): string {
  if (message.from.alias) return message.from.alias;
  if (message.from.session) return message.from.session.slice(0, 8);
  return "unknown";
}

function problemOf(entry: RosterEntry | undefined, message: Message) {
  if (entry) {
    const target = targetName(entry);
    return { subject: target, text: `has not reached ${target}` };
  }
  const selectors = message.to.join(", ");
  return {
    subject: `no live session matches ${selectors}`,
    text: `has no live session that matches ${selectors}`,
  };
}

// A bare escalate_to is a role; a main session holds none, so alias: reaches an orchestrator desk.
function escalationSelector(escalateTo: string): string {
  if (escalateTo.includes(":")) return escalateTo;
  return `role:${escalateTo}`;
}

// To the sender when it was a session, and to escalate_to; without an entry no live session
// matches the message at all.
export function escalationOf(
  message: Message,
  entry: RosterEntry | undefined,
  escalateTo: string,
  now: number,
): SendInput {
  const sender = message.from.session;
  const target = escalationSelector(escalateTo);
  const to = [...(sender ? [`session:${sender}`] : []), target];
  const problem = problemOf(entry, message);
  const about = message.subject ? ` (${message.subject})` : "";
  return {
    from: { alias: FROM },
    to,
    subject: `${SUBJECT}: ${problem.subject}`,
    body: `Message ${message.id}${about} from ${senderName(message)} ${problem.text} after ${ageOf(message.createdAt, now)}. Check it with: pmcp sessions sent ${message.id}`,
    replyTo: message.id,
    once: true,
    kind: "escalation",
  };
}

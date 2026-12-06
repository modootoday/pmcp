import type { Message, Recipient } from "../types.js";
import { selectorsFor } from "./select.js";

// Inbox keys that hold no session's mail. The + prefix is one inboxKey never produces, so no
// session, alias or desk key can collide with them, and receipts leave them out.
export const RESERVED_PREFIX = "+";

// A delivery or acknowledgement under a non-session selector, filed by selector so it outlives
// the session that saw the message and reaches every session the selector names.
export function selectorKey(selector: string): string {
  return `${RESERVED_PREFIX}sel.${fnv1a(selector)}`;
}

// The selector keys a delivery to or acknowledgement by this recipient also marks; a session
// selector is followed up per session, and all is never followed up.
export function reachKeysOf(message: Message, recipient: Recipient): string[] {
  return selectorsFor(message, recipient)
    .filter((selector) => selector !== "all")
    .filter((selector) => !selector.startsWith("session:"))
    .map(selectorKey);
}

// An acknowledgement from outside any session, such as the operator's shell.
export const ANYONE_KEY = `${RESERVED_PREFIX}anyone`;

// Follow-up claims for a message no live session matches.
export const UNMATCHED_KEY = `${RESERVED_PREFIX}unmatched`;

export function isReservedKey(key: string): boolean {
  return key.startsWith(RESERVED_PREFIX);
}

// Two 32-bit FNV-1a passes with different seeds: no crypto module on the hook path.
function fnv1a(text: string): string {
  let first = 0x811c9dc5;
  let second = 0x01000193 ^ 0x5bd1e995;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ code, 0x01000193) >>> 0;
  }
  return `${first.toString(16).padStart(8, "0")}${second.toString(16).padStart(8, "0")}`;
}

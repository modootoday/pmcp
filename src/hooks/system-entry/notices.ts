import type { Decision, NeutralEvent } from "../contract.js";

// The events whose context the runtime shows the session; a notice never blocks.
const NOTICE_EVENTS: ReadonlySet<NeutralEvent> = new Set([
  "session_start",
  "prompt",
]);

export function withNotices(
  decision: Decision,
  event: NeutralEvent,
  notices: readonly string[],
): Decision {
  if (notices.length === 0 || !NOTICE_EVENTS.has(event)) return decision;
  return { ...decision, context: [...(decision.context ?? []), ...notices] };
}

import type { MailboxSettings } from "../types.js";

export const FOLLOWUP_DEFAULTS = {
  rewakeAfter: 5,
  escalateAfter: 30,
  escalateTo: "orchestrator",
} as const;

// Thresholds in milliseconds; 0 turns a step off.
export interface Followup {
  readonly rewakeMs: number;
  readonly escalateMs: number;
  readonly escalateTo: string;
}

// wake = false asks for no wakes at all, so it stops the rewake too; escalation is mail only.
export function followupOf(settings: MailboxSettings): Followup {
  const rewake =
    settings.wake === false
      ? 0
      : (settings.rewakeAfter ?? FOLLOWUP_DEFAULTS.rewakeAfter);
  const escalate = settings.escalateAfter ?? FOLLOWUP_DEFAULTS.escalateAfter;
  return {
    rewakeMs: rewake * 60_000,
    escalateMs: escalate * 60_000,
    escalateTo: settings.escalateTo ?? FOLLOWUP_DEFAULTS.escalateTo,
  };
}

// The earliest age at which the tick has anything to do, or undefined when both steps are off.
export function firstStepMs(followup: Followup): number | undefined {
  const steps = [followup.rewakeMs, followup.escalateMs].filter((ms) => ms > 0);
  if (steps.length === 0) return undefined;
  return Math.min(...steps);
}

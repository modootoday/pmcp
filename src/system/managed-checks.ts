import { CLAUDE_MANAGED, CODEX_REQUIREMENTS } from "./paths.js";

interface ClaudeManaged {
  readonly allowManagedHooksOnly?: unknown;
  readonly hooks?: Record<string, { hooks?: { onFailure?: unknown }[] }[]>;
}

function parse(text: string): ClaudeManaged | null {
  try {
    return JSON.parse(text) as ClaudeManaged;
  } catch {
    return null;
  }
}

// What a Claude managed file must hold for the floor to stand: managed-only hooks, and a
// tool-call hook that blocks when it fails or does not start.
export function claudeProblems(text: string | null): string[] {
  if (text === null) return [`${CLAUDE_MANAGED} is absent`];
  const managed = parse(text);
  if (managed === null) return [`${CLAUDE_MANAGED} is not JSON`];
  const problems: string[] = [];
  if (managed.allowManagedHooksOnly !== true)
    problems.push(`${CLAUDE_MANAGED} does not set allowManagedHooksOnly`);
  const gates = Object.values(managed.hooks ?? {})
    .flat()
    .flatMap((entry) => entry.hooks ?? [])
    .filter((hook) => hook.onFailure === "block");
  if (gates.length === 0)
    problems.push(`${CLAUDE_MANAGED} has no hook with onFailure block`);
  return problems;
}

export function codexProblems(text: string | null): string[] {
  if (text === null) return [`${CODEX_REQUIREMENTS} is absent`];
  const problems: string[] = [];
  if (!/^allow_managed_hooks_only\s*=\s*true\s*$/mu.test(text))
    problems.push(
      `${CODEX_REQUIREMENTS} does not set allow_managed_hooks_only`,
    );
  if (!/^\[features\]\s*\nhooks\s*=\s*true\s*$/mu.test(text))
    problems.push(`${CODEX_REQUIREMENTS} does not set [features] hooks`);
  if (!/^onFailure\s*=\s*"block"\s*$/mu.test(text))
    problems.push(`${CODEX_REQUIREMENTS} has no hook with onFailure block`);
  return problems;
}

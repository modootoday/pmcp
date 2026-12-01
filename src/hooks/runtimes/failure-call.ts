import type { ToolKind } from "../contract.js";

// What the loader needs to judge a tool call when the hook body cannot load: where the tool, the
// command, the working directory and the paths stand in the native payload (dotted keys, the
// first one present wins), and which tool names read, edit or run a shell. policy.json carries
// it, so the loader stays free of every runtime's vocabulary.
export interface FailureCall {
  readonly tool: readonly string[];
  readonly command: readonly string[];
  readonly cwd: readonly string[];
  readonly paths: readonly string[];
  // Where a patch text names the files it edits, when the runtime edits through a patch.
  readonly patch?: readonly string[];
  readonly read: readonly string[];
  readonly edit: readonly string[];
  readonly shell: readonly string[];
}

export function failureCall(
  fields: Pick<FailureCall, "tool" | "command" | "cwd" | "paths" | "patch">,
  kinds: Readonly<Record<string, ToolKind>>,
): FailureCall {
  const named = (kind: ToolKind) =>
    Object.entries(kinds)
      .filter(([, value]) => value === kind)
      .map(([name]) => name);
  return {
    ...fields,
    read: named("read"),
    edit: named("edit"),
    shell: named("shell"),
  };
}

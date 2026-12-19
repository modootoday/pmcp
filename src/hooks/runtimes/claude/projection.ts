import { hookLabel } from "../label.js";
import type { FileEdit, HookProjection } from "../types.js";

export const SETTINGS_FILE = ".claude/settings.json";

// Use CLAUDE_PROJECT_DIR so nested working directories resolve the same projected bundle.
// Claude reads exit 1 as a pass, so a tool call whose hook cannot start exits 2 and is refused;
// other events keep node's code, as a refused Stop would keep the session from stopping.
export function command(event: string): string {
  const run = `node "$CLAUDE_PROJECT_DIR/.agents/pmcp-hooks/hook.mjs" claude ${event}`;
  return event === "before_tool" ? `${run} || exit 2` : run;
}

export function project(plan: HookProjection): FileEdit[] {
  const byEvent = new Map<string, unknown[]>();
  for (const binding of plan.bindings) {
    const entries = byEvent.get(binding.native) ?? [];
    entries.push({
      ...(binding.matcher ? { matcher: binding.matcher } : {}),
      hooks: [
        {
          type: "command",
          command: command(binding.event),
          timeout: binding.timeoutSec,
          statusMessage: hookLabel(binding.event),
        },
      ],
    });
    byEvent.set(binding.native, entries);
  }
  return [...byEvent].map(([native, entries]) => ({
    file: SETTINGS_FILE,
    key: ["hooks", native],
    entries,
  }));
}

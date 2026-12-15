import type { NeutralEvent, ToolKind } from "../hooks/contract.js";
import { NEUTRAL_EVENTS } from "../hooks/contract.js";
import { RUNTIMES } from "../hooks/runtimes/index.js";
import type { NativeBinding } from "../hooks/runtimes/types.js";
import { SYSTEM_HOOK } from "./paths.js";
import type { SystemSettings, SystemTarget } from "./settings.js";

// The agent's user sets these, and each would run its own code inside the root-owned node
// before the hook does: preloads, module paths, and a compile cache it could write.
const UNSET = [
  "LD_AUDIT",
  "LD_LIBRARY_PATH",
  "LD_PRELOAD",
  "NODE_COMPILE_CACHE",
  "NODE_OPTIONS",
  "NODE_PATH",
  "NODE_V8_COVERAGE",
];

const ALL_TOOLS: readonly ToolKind[] = ["shell", "edit", "read", "other"];

export function hookCommand(
  settings: SystemSettings,
  runtime: SystemTarget,
  event: NeutralEvent,
): string {
  const unset = UNSET.map((name) => `-u ${name}`).join(" ");
  return `/usr/bin/env ${unset} ${settings.node} ${SYSTEM_HOOK} ${runtime} ${event}`;
}

// With managed-only mode on, the project's own hook entries no longer run, so the system hook
// listens to every event the runtime has and every tool.
export function systemBindings(
  settings: SystemSettings,
  runtime: SystemTarget,
): NativeBinding[] {
  return NEUTRAL_EVENTS.flatMap((event) =>
    RUNTIMES[runtime].bindings(event, ALL_TOOLS, settings.timeoutSec),
  );
}

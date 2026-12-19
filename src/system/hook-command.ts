import type { NeutralEvent, ToolKind } from "../hooks/contract.js";
import { NEUTRAL_EVENTS } from "../hooks/contract.js";
import { RUNTIMES } from "../hooks/runtimes/index.js";
import type { NativeBinding } from "../hooks/runtimes/types.js";
import { SYSTEM_HOOK } from "./paths.js";
import type { SystemSettings, SystemTarget } from "./settings.js";

const ALL_TOOLS: readonly ToolKind[] = ["shell", "edit", "read", "other"];

// The hook starts with nothing of the session's environment: any inherited variable (a preload,
// NODE_OPTIONS, OPENSSL_CONF) can make the root-owned node load the user's code. The payload
// carries the cwd and session, so no runtime variable is needed.
export function hookEnvironment(
  settings: SystemSettings,
): Readonly<Record<string, string>> {
  return {
    HOME: settings.home,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    PATH: settings.path,
    TZ: "UTC",
  };
}

export function hookCommand(
  settings: SystemSettings,
  runtime: SystemTarget,
  event: NeutralEvent,
): string {
  const env = Object.entries(hookEnvironment(settings))
    .map(([name, value]) => `${name}=${value}`)
    .join(" ");
  return `/usr/bin/env -i ${env} ${settings.node} ${SYSTEM_HOOK} ${runtime} ${event}`;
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

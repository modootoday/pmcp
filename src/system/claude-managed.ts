import { hookCommand, systemBindings } from "./hook-command.js";
import type { SystemSettings } from "./settings.js";

// A failed or missing tool-call hook blocks; only PreToolUse reads onFailure.
const GATE_EVENT = "before_tool";

// Claude starts each hook with /bin/sh; an inherited preload would run inside it first.
const CLEARED_ENV = ["LD_AUDIT", "LD_LIBRARY_PATH", "LD_PRELOAD"];

function hooks(settings: SystemSettings): Record<string, unknown[]> {
  const byNative: Record<string, unknown[]> = {};
  for (const binding of systemBindings(settings, "claude")) {
    const entries = byNative[binding.native] ?? [];
    entries.push({
      ...(binding.matcher ? { matcher: binding.matcher } : {}),
      hooks: [
        {
          type: "command",
          command: hookCommand(settings, "claude", binding.event),
          timeout: binding.timeoutSec,
          ...(binding.event === GATE_EVENT ? { onFailure: "block" } : {}),
        },
      ],
    });
    byNative[binding.native] = entries;
  }
  return byNative;
}

// /etc/claude-code/managed-settings.d/50-pmcp.json. Keys are written in a fixed order so the
// same settings always render the same bytes.
export function claudeManaged(settings: SystemSettings): string {
  const env: Record<string, string> = { HOME: settings.home };
  for (const name of CLEARED_ENV) env[name] = "";
  env["PATH"] = settings.path;
  const managed = {
    allowManagedHooksOnly: true,
    enabledPlugins: Object.fromEntries(
      settings.enabledPlugins.map((plugin) => [plugin, true]),
    ),
    env,
    hooks: hooks(settings),
    permissions: { disableBypassPermissionsMode: "disable" },
  };
  return `${JSON.stringify(managed, null, 2)}\n`;
}

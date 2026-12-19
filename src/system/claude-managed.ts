import { hookCommand, systemBindings } from "./hook-command.js";
import type { SystemSettings } from "./settings.js";

// A failed or missing tool-call hook blocks; only PreToolUse reads onFailure.
const GATE_EVENT = "before_tool";

// Claude starts hooks and the session's commands with a shell: each of these would run the
// user's code in it first (a preload, a startup file, a command prefix).
const CLEARED_ENV = [
  "BASH_ENV",
  "CLAUDE_CODE_SHELL_PREFIX",
  "ENV",
  "LD_AUDIT",
  "LD_LIBRARY_PATH",
  "LD_PRELOAD",
];
const SHELL = "/bin/bash";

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

function environment(settings: SystemSettings): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of CLEARED_ENV) env[name] = "";
  env["HOME"] = settings.home;
  env["PATH"] = settings.path;
  env["SHELL"] = SHELL;
  return Object.fromEntries(
    Object.keys(env)
      .sort()
      .map((key) => [key, env[key]!]),
  );
}

function mcp(settings: SystemSettings): Record<string, unknown> {
  if (!settings.mcpServers) return {};
  return {
    allowManagedMcpServersOnly: true,
    allowedMcpServers: settings.mcpServers.map((server) => ({
      serverName: server.name,
    })),
  };
}

// /etc/claude-code/managed-settings.d/50-pmcp.json. Keys are written in a fixed order so the
// same settings always render the same bytes.
export function claudeManaged(settings: SystemSettings): string {
  const managed = {
    allowManagedHooksOnly: true,
    ...mcp(settings),
    enabledPlugins: Object.fromEntries(
      settings.enabledPlugins.map((plugin) => [plugin, true]),
    ),
    env: environment(settings),
    hooks: hooks(settings),
    permissions: { disableBypassPermissionsMode: "disable" },
    ...(settings.knownMarketplaces
      ? { strictKnownMarketplaces: settings.knownMarketplaces }
      : {}),
  };
  return `${JSON.stringify(managed, null, 2)}\n`;
}

import { hookCommand, systemBindings } from "./hook-command.js";
import { SYSTEM_DIR } from "./paths.js";
import type { SystemSettings } from "./settings.js";

const GATE_EVENT = "before_tool";
const TOOL_EVENTS = new Set(["before_tool", "after_tool"]);

function quoted(value: string): string {
  return JSON.stringify(value);
}

// The keys are the ones measured to hold (research:pmcp/20261215044918): an unknown key in a
// requirements hook stops Codex at session start.
function hookTables(settings: SystemSettings): string[] {
  const lines: string[] = [];
  for (const binding of systemBindings(settings, "codex")) {
    const matcher =
      binding.matcher ?? (TOOL_EVENTS.has(binding.event) ? ".*" : undefined);
    lines.push("", `[[hooks.${binding.native}]]`);
    if (matcher !== undefined) lines.push(`matcher = ${quoted(matcher)}`);
    lines.push(
      "",
      `[[hooks.${binding.native}.hooks]]`,
      'type = "command"',
      `command = ${quoted(hookCommand(settings, "codex", binding.event))}`,
    );
    if (binding.event === GATE_EVENT) lines.push('onFailure = "block"');
  }
  return lines;
}

// A server Codex has that is not listed here, or whose command or URL differs, is disabled.
function mcpTables(settings: SystemSettings): string[] {
  if (!settings.mcpServers) return [];
  const lines = ["", "[mcp_servers]"];
  for (const server of settings.mcpServers) {
    lines.push("", `[mcp_servers.${quoted(server.name)}.identity]`);
    if (server.command !== undefined)
      lines.push(`command = ${quoted(server.command)}`);
    if (server.url !== undefined) lines.push(`url = ${quoted(server.url)}`);
  }
  return lines;
}

// /etc/codex/requirements.toml, owned whole by pmcp. [features] hooks = true is what keeps a
// -c features.hooks=false from dropping every managed hook.
export function codexRequirements(settings: SystemSettings): string {
  return [
    "# Written by pmcp system render. pmcp owns this file; change [system] and render again.",
    "allow_managed_hooks_only = true",
    "",
    "[features]",
    "hooks = true",
    "",
    "[hooks]",
    `managed_dir = ${quoted(SYSTEM_DIR)}`,
    ...hookTables(settings),
    ...mcpTables(settings),
    "",
  ].join("\n");
}

import { join } from "node:path";

import type { CompiledPolicy, SystemSection } from "../hooks/compiled.js";
import { loweringFor } from "../hooks/compile/bindings.js";
import { readGuards } from "../hooks/compile/guards.js";
import { readSessions } from "../hooks/compile/sessions.js";
import { DEFAULT_LOG_SETTINGS } from "../logging/settings.js";
import { hookEnvironment } from "./hook-command.js";
import { CLAUDE_MANAGED_DIR, CODEX_MANAGED_DIR, SYSTEM_DIR } from "./paths.js";
import type { SystemSettings } from "./settings.js";

// What a session could edit to take the floor away or reroute it: the user and local settings
// that register hooks and MCP servers, the plugins that run under managed-only mode, Codex's
// own config, and the system tier itself (root-owned already; refused here too).
function systemSection(settings: SystemSettings): SystemSection {
  const home = settings.home;
  return {
    protect: {
      files: [
        join(home, ".claude.json"),
        join(home, ".claude/settings.json"),
        join(home, ".claude/settings.local.json"),
        join(home, ".codex/config.toml"),
        join(home, ".codex/hooks.json"),
      ],
      trees: [
        join(home, ".claude/plugins"),
        SYSTEM_DIR,
        CLAUDE_MANAGED_DIR,
        CODEX_MANAGED_DIR,
      ],
      projectFiles: [".mcp.json"],
    },
    env: hookEnvironment(settings),
    node: settings.node,
  };
}

export function compileFloor(settings: SystemSettings): CompiledPolicy {
  const guards = readGuards(settings.guards);
  const sessions = readSessions(undefined);
  const asks = guards.some(
    (guard) => guard.mode === "ask" || guard.mode === "graded",
  );
  return {
    contract: 2,
    targets: settings.targets,
    ...(settings.emergencyOffFile
      ? { emergencyOffFile: settings.emergencyOffFile }
      : {}),
    log: DEFAULT_LOG_SETTINGS,
    sessions: {
      staleMs: sessions.staleMs,
      keepBroadcasts: sessions.keepBroadcasts,
    },
    guards,
    custom: [],
    lowering: loweringFor(settings.targets, "deny", asks),
    system: systemSection(settings),
  };
}

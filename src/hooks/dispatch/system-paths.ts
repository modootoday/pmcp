import { basename, dirname, join } from "node:path";

import type { SystemSection } from "../compiled.js";
import type { Decision, HookInput } from "../contract.js";
import { readScript } from "../shell/classify.js";
import { guardedPaths, touches } from "./bundle.js";

const REASON =
  "The runtime settings, plugins, MCP servers and system files that hold the pmcp guards are changed by the operator with root, not from a session.";
// The runtimes' own commands that install plugins and MCP servers write the protected files
// from inside one process the guard cannot follow.
const RUNTIME_WRITERS: Readonly<Record<string, ReadonlySet<string>>> = {
  claude: new Set(["mcp", "plugin", "plugins"]),
  codex: new Set(["mcp", "plugin", "plugins"]),
};

// A script the parser cannot read is judged by what it spells: the last two parts of each path.
function spellingOf(path: string): string {
  return join(basename(dirname(path)), basename(path));
}

function runsRuntimeWriter(input: HookInput): boolean {
  const tool = input.tool;
  if (tool?.kind !== "shell") return false;
  const read = tool.steps
    ? { steps: tool.steps }
    : readScript(tool.command ?? "");
  if ("error" in read) return false;
  return read.steps.some((step) => {
    const subs = RUNTIME_WRITERS[basename(step.argv[0] ?? "")];
    if (!subs) return false;
    const sub = step.argv.slice(1).find((word) => !word.startsWith("-"));
    return sub !== undefined && subs.has(sub);
  });
}

export function protectSystemPaths(
  input: HookInput,
  system: SystemSection | undefined,
): Decision {
  if (!system || input.event !== "before_tool" || !input.tool) return {};
  const { trees, projectFiles } = system.protect;
  const spellings = [
    ...[...system.protect.files, ...trees].map(spellingOf),
    ...projectFiles,
    ...Object.keys(RUNTIME_WRITERS).flatMap((program) =>
      [...RUNTIME_WRITERS[program]!].map((sub) => `${program} ${sub}`),
    ),
  ];
  const systemSet = guardedPaths(system.protect.files, trees, spellings, true);
  // Project files live in the checkout itself, so repo-wide git/archive actions there are not writes into them.
  const projectSet = guardedPaths(
    projectFiles.map((file) => join(input.projectRoot, file)),
    [],
    projectFiles,
    false,
  );
  if (
    runsRuntimeWriter(input) ||
    touches(input, systemSet) ||
    touches(input, projectSet)
  )
    return { verdict: "deny", reason: REASON };
  return {};
}

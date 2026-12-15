import { basename, dirname, join } from "node:path";

import type { SystemSection } from "../compiled.js";
import type { Decision, HookInput } from "../contract.js";
import { guardedPaths, touches } from "./bundle.js";

const REASON =
  "The runtime settings, plugins and system files that hold the pmcp guards are changed by the operator with root, not from a session.";

// A script the parser cannot read is judged by what it spells: the last two parts of each path.
function spellingOf(path: string): string {
  return join(basename(dirname(path)), basename(path));
}

export function protectSystemPaths(
  input: HookInput,
  system: SystemSection | undefined,
): Decision {
  if (!system || input.event !== "before_tool" || !input.tool) return {};
  const { files, trees } = system.protect;
  const set = guardedPaths(files, trees, [...files, ...trees].map(spellingOf));
  return touches(input, set) ? { verdict: "deny", reason: REASON } : {};
}

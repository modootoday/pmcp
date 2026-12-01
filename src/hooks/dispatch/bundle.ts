import { resolve } from "node:path";

import {
  HOOK_BODY_FILE,
  HOOK_FILE,
  LOCK_FILE,
  POLICY_FILE,
} from "../compiled.js";
import type { Decision, HookInput } from "../contract.js";
import { expandPath } from "../../sessions/paths.js";
import { readScript } from "../shell/classify.js";

// A session that could rewrite the files that judge it could switch every guard off; only
// `pmcp project`, which names none of them on its command line, writes them.
const REASON =
  "The hook bundle and pmcp.lock are written by pmcp project; a session may not change or remove them.";
const FILES = [HOOK_BODY_FILE, HOOK_FILE, POLICY_FILE, LOCK_FILE];
// Programs that change or remove a file they are given; reading programs and git stay allowed.
const WRITERS = new Set([
  "rm",
  "rmdir",
  "unlink",
  "mv",
  "cp",
  "install",
  "ln",
  "tee",
  "dd",
  "truncate",
  "shred",
  "sed",
  "perl",
  "chmod",
  "chown",
  "touch",
  "patch",
  "rsync",
  "ed",
  "ex",
  "vi",
  "vim",
  "nano",
]);

export function protectBundle(input: HookInput): Decision {
  const tool = input.tool;
  if (input.event !== "before_tool" || !tool) return {};
  const targets = FILES.map((file) => expandPath(input.projectRoot, file));
  if (tool.kind === "edit")
    return tool.paths.some((path) => targets.includes(resolve(path)))
      ? { verdict: "deny", reason: REASON }
      : {};
  if (tool.kind !== "shell") return {};
  const read = tool.steps
    ? { steps: tool.steps }
    : readScript(tool.command ?? "");
  // A script that cannot be read may still run its first lines, but only a named file is refused.
  if ("error" in read) return {};
  const names = read.steps.some((step) => {
    const at = (word: string) =>
      targets.includes(expandPath(resolve(input.cwd, step.dir), word));
    if (step.redirects.some((r) => r.op !== "<" && at(r.target))) return true;
    return WRITERS.has(step.argv[0] ?? "") && step.raw.some(at);
  });
  return names ? { verdict: "deny", reason: REASON } : {};
}

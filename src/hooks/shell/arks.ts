// arks keeps git's verbs with git's meaning and adds Kinetic verbs git lacks. Until arks reports
// each verb's effect itself (help --json), a verb that is neither git's nor a known Kinetic read
// counts as changing the repository.

const GIT_VERBS: ReadonlySet<string> = new Set([
  "add",
  "am",
  "apply",
  "archive",
  "bisect",
  "blame",
  "branch",
  "bundle",
  "cat-file",
  "check-ignore",
  "checkout",
  "cherry",
  "cherry-pick",
  "clean",
  "clone",
  "commit",
  "config",
  "describe",
  "diff",
  "fetch",
  "for-each-ref",
  "format-patch",
  "fsck",
  "gc",
  "grep",
  "init",
  "log",
  "ls-files",
  "ls-remote",
  "ls-tree",
  "merge",
  "merge-base",
  "mv",
  "notes",
  "pull",
  "push",
  "range-diff",
  "rebase",
  "reflog",
  "remote",
  "reset",
  "restore",
  "rev-list",
  "rev-parse",
  "revert",
  "rm",
  "shortlog",
  "show",
  "show-ref",
  "sparse-checkout",
  "stash",
  "status",
  "submodule",
  "switch",
  "symbolic-ref",
  "tag",
  "update-ref",
  "worktree",
]);

// Kinetic verbs, alone or with their first argument, that only read.
const KINETIC_READS: ReadonlySet<string> = new Set([
  "sl",
  "revset",
  "help",
  "conflict list",
  "conflict inspect",
  "op log",
  "kinetic status",
]);

export function isKineticVerb(sub: string): boolean {
  return sub !== "" && !GIT_VERBS.has(sub);
}

export function kineticMutates(sub: string, next: string): boolean {
  return !KINETIC_READS.has(sub) && !KINETIC_READS.has(`${sub} ${next}`);
}

// kinetic disable --purge drops the Kinetic state, the operation log with it.
export function kineticDiscards(
  sub: string,
  next: string,
  args: readonly string[],
): boolean {
  return sub === "kinetic" && next === "disable" && args.includes("--purge");
}

// Switching Kinetic writes the shared .git/config and sidecar, so it changes every worktree.
// "always" switches it; "when off" (ws spawn, sandbox fork) turns it on only if it is off.
export function kineticSwitch(
  sub: string,
  next: string,
  args: readonly string[],
): "always" | "when off" | null {
  if (sub === "kinetic" && (next === "enable" || next === "disable"))
    return "always";
  // init-db and ws are the aliases arks 2.2.0 lists for init and workspace.
  const init = sub === "init" || sub === "init-db";
  if (init && args.includes("--kinetic")) return "always";
  const workspace = sub === "ws" || sub === "workspace";
  if (workspace && next === "spawn") return "when off";
  if (sub === "sandbox" && next === "fork") return "when off";
  return null;
}

// The branch an arks push or lane push lands on with --onto, or null without one.
export function ontoTarget(args: readonly string[]): string | null {
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index]!;
    if (word === "--") return null;
    if (word === "--onto") return args[index + 1] ?? "";
    if (word.startsWith("--onto=")) return word.slice("--onto=".length);
  }
  return null;
}

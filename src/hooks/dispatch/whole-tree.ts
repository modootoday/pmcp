import { resolve } from "node:path";

import type { ShellStep } from "../contract.js";
import { checkoutOf } from "../../sessions/checkout.js";
import { gitCall } from "../shell/classify.js";

// Git subcommands that remove or overwrite files nobody named when no pathspec is given, and
// so are judged by the tree they act on rather than by their words.
const VALUE_OPTIONS: Readonly<Record<string, readonly string[]>> = {
  clean: ["-e", "--exclude"],
  stash: ["-m", "--message", "--pathspec-from-file"],
  "checkout-index": [],
};
// The short options of each subcommand that take a value, as the rest of a cluster or the next word.
const SHORT_VALUES: Readonly<Record<string, string>> = {
  clean: "e",
  stash: "m",
  "checkout-index": "",
};

function shortFlags(word: string, sub: string): string {
  if (!/^-[^-]/u.test(word)) return "";
  const letters = word.slice(1);
  const value = SHORT_VALUES[sub] ?? "";
  const at = value ? letters.search(new RegExp(`[${value}]`, "u")) : -1;
  return at >= 0 ? letters.slice(0, at + 1) : letters;
}

interface Parsed {
  readonly flags: string;
  readonly long: readonly string[];
  readonly pathspec: readonly string[];
}

// The words after the subcommand split into short flag letters, long options and pathspec;
// an option's value is neither, and everything after -- is pathspec.
function parse(args: readonly string[], sub: string): Parsed {
  const values = VALUE_OPTIONS[sub] ?? [];
  const short = SHORT_VALUES[sub] ?? "";
  let flags = "";
  const long: string[] = [];
  const pathspec: string[] = [];
  let ended = false;
  for (let at = 0; at < args.length; at += 1) {
    const word = args[at]!;
    if (ended) {
      pathspec.push(word);
      continue;
    }
    if (word === "--") {
      ended = true;
      continue;
    }
    if (word.startsWith("--")) {
      const name = word.split("=")[0]!;
      long.push(name);
      if (values.includes(name) && !word.includes("=")) at += 1;
      continue;
    }
    if (word.startsWith("-") && word.length > 1) {
      const letters = shortFlags(word, sub);
      flags += letters;
      if (short && letters.endsWith(short) && letters === word.slice(1))
        at += 1;
      continue;
    }
    pathspec.push(word);
  }
  return { flags, long, pathspec };
}

// The directory git acts in: the step's, moved by every -C in turn, or the work tree it is given.
function gitDir(step: ShellStep, dir: string, at: number): string {
  let where = dir;
  const argv = step.argv;
  for (let index = 1; index < at; index += 1) {
    const word = argv[index]!;
    if (word === "-C") {
      where = resolve(where, argv[index + 1] ?? "");
      index += 1;
      continue;
    }
    if (word.startsWith("--work-tree="))
      return resolve(where, word.slice("--work-tree=".length));
    if (word === "--work-tree") return resolve(where, argv[index + 1] ?? "");
  }
  const assigned = step.raw.find((word) => word.startsWith("GIT_WORK_TREE="));
  if (assigned) return resolve(where, assigned.slice("GIT_WORK_TREE=".length));
  return where;
}

function treeOf(dir: string): string | undefined {
  return checkoutOf(dir)?.root;
}

// Only ignored files are out of git's reach: the bundle is gitignored, and a removed tracked
// or untracked bundle file now fails closed, so -u and a plain clean stay allowed.
function ignored(parsed: Parsed): boolean {
  return /a/u.test(parsed.flags) || parsed.long.includes("--all");
}

// Pathspec magic (:/, :(top), :!x, :^x) reaches beyond the words themselves.
function magic(pathspec: readonly string[]): boolean {
  return pathspec.some((word) => word.startsWith(":"));
}

const MAGIC_WRITERS = new Set(["checkout", "restore", "rm"]);

function onlyIndex(sub: string, args: readonly string[]): boolean {
  if (sub === "rm") return args.includes("--cached");
  if (sub !== "restore") return false;
  const staged = args.some((word) => word === "--staged" || word === "-S");
  const worktree = args.some((word) => word === "--worktree" || word === "-W");
  return staged && !worktree;
}

// The directory whose whole content a git step may remove or overwrite without naming a path:
// clean -x or -X from where it runs down, stash -a and checkout-index -f -a over the checkout, and
// a pathspec with magic over the checkout.
export function wholeTreeTarget(
  step: ShellStep,
  dir: string,
): string | undefined {
  const call = gitCall(step.argv);
  const args = step.argv.slice(call.at + 1);
  const where = gitDir(step, dir, call.at);
  if (call.sub === "clean") {
    const { flags, long, pathspec } = parse(args, "clean");
    if (flags.includes("n") || long.includes("--dry-run")) return undefined;
    if (!/[xX]/u.test(flags)) return undefined;
    if (magic(pathspec)) return treeOf(where);
    return pathspec.length === 0 ? where : undefined;
  }
  if (call.sub === "stash") {
    const verb = args[0] ?? "";
    // The words after save are its message, never a pathspec.
    if (verb === "save")
      return ignored(parse(args.slice(1), "stash")) ? treeOf(where) : undefined;
    if (verb !== "" && verb !== "push" && !verb.startsWith("-"))
      return undefined;
    const rest = verb === "push" ? args.slice(1) : args;
    const parsed = parse(rest, "stash");
    // A pathspec read from a file is not shown to the guard.
    const named =
      parsed.pathspec.length > 0 &&
      !magic(parsed.pathspec) &&
      !parsed.long.includes("--pathspec-from-file");
    return ignored(parsed) && !named ? treeOf(where) : undefined;
  }
  if (call.sub === "checkout-index") {
    const { flags, long } = parse(args, "checkout-index");
    const all = flags.includes("a") || long.includes("--all");
    const force = flags.includes("f") || long.includes("--force");
    return all && force ? treeOf(where) : undefined;
  }
  if (MAGIC_WRITERS.has(call.sub) && !onlyIndex(call.sub, args))
    return magic(args) ? treeOf(where) : undefined;
  return undefined;
}

import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

import {
  HOOK_BODY_FILE,
  HOOK_DIRECTORY,
  HOOK_FILE,
  LOCK_FILE,
  POLICY_FILE,
} from "../compiled.js";
import type {
  Decision,
  HookInput,
  ShellRedirect,
  ShellStep,
} from "../contract.js";
import { checkoutOf } from "../../sessions/checkout.js";
import { gitCall, readScript } from "../shell/classify.js";

// A session that could rewrite the files that judge it could switch every guard off; only
// `pmcp project`, which names none of them on its command line, writes them. The decision is
// what a command can touch, not how it is spelled: a path that resolves (symlinks followed) to
// a bundle file or to the bundle directory, with any program that does not only read it.
const REASON =
  "The hook bundle and pmcp.lock are written by pmcp project; a session may not change or remove them.";
const FILES = [HOOK_BODY_FILE, HOOK_FILE, POLICY_FILE, LOCK_FILE];
// What an inline script or a script file must not spell out; the bundle directory covers the
// three files in it.
const SPELLINGS = [
  LOCK_FILE,
  HOOK_DIRECTORY.split("/").at(-1)!,
  "hook-body.mjs",
];
const MAX_SCRIPT = 256 * 1024;

// Programs that only read what they are given (their redirects are still judged).
const READERS = new Set([
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "wc",
  "ls",
  "stat",
  "file",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "diff",
  "cmp",
  "sha1sum",
  "sha256sum",
  "sha512sum",
  "md5sum",
  "shasum",
  "test",
  "[",
  "du",
  "realpath",
  "readlink",
  "basename",
  "dirname",
  "tree",
  "jq",
  "od",
  "xxd",
  "hexdump",
  "strings",
  "echo",
  "printf",
  "pwd",
  "cd",
  "pushd",
  "popd",
  "true",
  "false",
  ":",
  "pmcp",
]);
// Interpreters read their operands as data; what they can do is in the code they are given.
const INTERPRETERS = new Set([
  "python",
  "python3",
  "node",
  "nodejs",
  "deno",
  "bun",
  "tsx",
  "ts-node",
  "ruby",
  "perl",
  "php",
  "lua",
  "awk",
  "gawk",
  "mawk",
  "eval",
]);
// Git subcommands that rewrite files in the tree; the rest only read or touch the index.
const GIT_WRITERS = new Set([
  "checkout",
  "restore",
  "reset",
  "apply",
  "am",
  "stash",
  "clean",
  "rm",
  "mv",
  "switch",
  "checkout-index",
]);
const FIND_WRITERS = new Set([
  "-delete",
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-fprint",
  "-fprintf",
  "-fls",
]);

interface Guarded {
  readonly files: Set<string>;
  readonly dirs: Set<string>;
  readonly parents: Set<string>;
}

// The deepest part of a path that exists is resolved, so a link above a file that is not
// there yet still leads to where the file would be.
function real(path: string): string {
  const rest: string[] = [];
  let dir = resolve(path);
  for (;;) {
    try {
      return join(realpathSync(dir), ...rest);
    } catch {
      const parent = dirname(dir);
      if (parent === dir) return resolve(path);
      rest.unshift(basename(dir));
      dir = parent;
    }
  }
}

// The checkout the session runs in, the checkout whose hooks run, and the main checkout of the
// repository: a desk loads its own bundle, and the main one is shared by every desk.
function roots(input: HookInput): string[] {
  const found = new Set<string>([input.projectRoot]);
  const own = checkoutOf(input.cwd);
  if (own) {
    found.add(own.root);
    if (!own.main && basename(own.commonDir) === ".git")
      found.add(dirname(own.commonDir));
  }
  return [...found];
}

function guarded(input: HookInput): Guarded {
  const files = new Set<string>();
  const dirs = new Set<string>();
  const parents = new Set<string>();
  for (const root of roots(input)) {
    for (const name of [root, real(root)]) {
      for (const file of FILES) {
        files.add(join(name, file));
        files.add(real(join(name, file)));
      }
      dirs.add(join(name, HOOK_DIRECTORY));
      dirs.add(real(join(name, HOOK_DIRECTORY)));
      for (let dir = dirname(join(name, HOOK_DIRECTORY)); ;) {
        parents.add(dir);
        const up = dirname(dir);
        if (up === dir) break;
        dir = up;
      }
    }
  }
  return { files, dirs, parents };
}

// Not expandPath: that maps a relative path to the main checkout, and a desk loads its own bundle.
function expandPath(base: string, path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  if (path.startsWith("$HOME/")) return join(homedir(), path.slice(6));
  return isAbsolute(path) ? path : resolve(base, path);
}

function globRegex(pattern: string): RegExp {
  let source = "";
  for (const char of pattern) {
    if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else if (char === "[" || char === "]") source += char;
    else source += char.replace(/[.+^${}()|\\]/gu, "\\$&");
  }
  return new RegExp(`^${source}$`, "u");
}

const GLOB = /[*?[]/u;

// Whether a word names a bundle file or the bundle directory, or (when `down`) a directory
// that holds them, as the shell would resolve it from `dir`.
function hits(
  word: string,
  dir: string,
  protectedSet: Guarded,
  down: boolean,
): boolean {
  if (word === "" || word.startsWith("-")) return false;
  const path = expandPath(dir, word);
  if (GLOB.test(path)) {
    const pattern = globRegex(path);
    return [...protectedSet.files, ...protectedSet.dirs].some((target) =>
      pattern.test(target),
    );
  }
  for (const candidate of new Set([path, real(path)])) {
    if (protectedSet.files.has(candidate) || protectedSet.dirs.has(candidate))
      return true;
    if (down && protectedSet.parents.has(candidate)) return true;
  }
  return false;
}

const RECURSIVE = /^(?:-[A-Za-z]*[rRa][A-Za-z]*|--recursive)$/u;

function operands(argv: readonly string[]): string[] {
  const found: string[] = [];
  let ended = false;
  for (const word of argv.slice(1)) {
    if (!ended && word === "--") ended = true;
    else if (ended || !word.startsWith("-")) found.push(word);
  }
  return found;
}

function exists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

function spells(text: string): boolean {
  return SPELLINGS.some((spelling) => text.includes(spelling));
}

// A script or a patch that spells a protected path out; one that cannot be read is not shown to.
function namesInFile(path: string): boolean {
  try {
    const info = statSync(path);
    return (
      info.isFile() &&
      info.size <= MAX_SCRIPT &&
      spells(readFileSync(path, "utf8"))
    );
  } catch {
    return false;
  }
}

// An interpreter writes what its code says: the words that are no file, and the script file
// it runs, are judged by what they name; a file given as data is only read (-i aside).
function interpreted(
  program: string,
  step: ShellStep,
  dir: string,
  set: Guarded,
): boolean {
  const args = step.argv.slice(1);
  const inPlace = args.some((word) => /^-[A-Za-z]*i/u.test(word));
  if (inPlace && args.some((word) => hits(word, dir, set, false))) return true;
  let script = true;
  for (const word of args) {
    if (word.startsWith("-")) continue;
    const path = expandPath(dir, word);
    if (!exists(path)) {
      if (spells(word)) return true;
      continue;
    }
    // The first file of a script language is the script; perl and awk take code inline.
    if (
      script &&
      program !== "perl" &&
      program !== "awk" &&
      program !== "gawk"
    ) {
      script = false;
      if (namesInFile(path)) return true;
    }
  }
  return false;
}

function copying(
  program: string,
  step: ShellStep,
  dir: string,
  set: Guarded,
): boolean {
  const targetFlag = step.argv.findIndex(
    (word) => word === "-t" || word.startsWith("--target-directory"),
  );
  let target: string | undefined;
  if (targetFlag >= 0) {
    const word = step.argv[targetFlag]!;
    target = word.includes("=")
      ? word.split("=")[1]
      : step.argv[targetFlag + 1];
  }
  const words = operands(step.argv).filter((word) => word !== target);
  if (program === "ln")
    return words.some((word) => hits(word, dir, set, false));
  const destination = target ?? words.at(-1);
  const sources = target === undefined ? words.slice(0, -1) : words;
  if (program === "mv" && sources.some((word) => hits(word, dir, set, false)))
    return true;
  if (destination === undefined) return false;
  if (hits(destination, dir, set, false)) return true;
  // Into a directory, the copy takes each source's name; that may be a bundle file's.
  return sources.some((word) =>
    hits(join(destination, basename(word)), dir, set, false),
  );
}

function touchesBundle(step: ShellStep, cwd: string, set: Guarded): boolean {
  const dir = resolve(cwd, step.dir);
  const program = basename(step.argv[0] ?? "");
  const argv = step.argv;
  if (program === "" || program === "pmcp") return false;
  if (program === "git") {
    const sub = gitCall(argv).sub;
    // A patch writes the files its text names, and the command line does not.
    if (sub === "apply" || sub === "am")
      return operands(argv).some((word) => namesInFile(expandPath(dir, word)));
    return (
      GIT_WRITERS.has(sub) &&
      operands(argv).some((word) => hits(word, dir, set, true))
    );
  }
  if (program === "cp" || program === "install" || program === "rsync")
    return copying(program, step, dir, set);
  if (program === "mv" || program === "ln")
    return copying(program, step, dir, set);
  if (program === "sed")
    return (
      argv.some((word) => /^-[A-Za-z]*i|^--in-place/u.test(word)) &&
      operands(argv).some((word) => hits(word, dir, set, false))
    );
  if (program === "find")
    return (
      argv.some((word) => FIND_WRITERS.has(word)) &&
      operands(argv).some((word) => hits(word, dir, set, true))
    );
  if (INTERPRETERS.has(program)) return interpreted(program, step, dir, set);
  if (READERS.has(program)) return false;
  const down = argv.some((word) => RECURSIVE.test(word));
  return operands(argv).some((word) => hits(word, dir, set, down));
}

function redirectsInto(
  redirects: readonly ShellRedirect[],
  dirs: readonly string[],
  set: Guarded,
): boolean {
  return redirects.some(
    (redirect) =>
      !redirect.op.startsWith("<") &&
      dirs.some((dir) => hits(redirect.target, dir, set, false)),
  );
}

export function protectBundle(input: HookInput): Decision {
  const tool = input.tool;
  if (input.event !== "before_tool" || !tool) return {};
  const refuse: Decision = { verdict: "deny", reason: REASON };
  const set = guarded(input);
  if (tool.kind === "edit")
    return tool.paths.some((path) =>
      hits(resolve(input.cwd, path), input.cwd, set, false),
    )
      ? refuse
      : {};
  if (tool.kind !== "shell") return {};
  const command = tool.command ?? "";
  const read = tool.steps
    ? { steps: tool.steps, redirects: tool.redirects ?? [] }
    : readScript(command);
  // A script the parser cannot read may still run its first lines: refuse it when it names one.
  if ("error" in read) return spells(command) ? refuse : {};
  const dirs = [
    resolve(input.cwd),
    ...new Set(read.steps.map((step) => resolve(input.cwd, step.dir))),
  ];
  if (redirectsInto(read.redirects, dirs, set)) return refuse;
  for (const step of read.steps) {
    if (redirectsInto(step.redirects, dirs, set)) return refuse;
    if (touchesBundle(step, input.cwd, set)) return refuse;
  }
  return {};
}

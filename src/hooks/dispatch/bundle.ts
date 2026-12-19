import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";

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
import { SHELLS } from "../shell/vocabulary.js";
import { intoDirs } from "./into-dirs.js";
import { pmcpArgs } from "./pmcp-program.js";
import { wholeTreeTarget } from "./whole-tree.js";

// Only `pmcp project` may write the files that judge a session, or it could switch the guards
// off. The decision is what a command can touch, not how it is spelled: a path that resolves
// (symlinks followed) to a bundle file or directory, given to a program that does not only read.
const REASON =
  "The hook bundle and pmcp.lock are written by pmcp project; a session may not change or remove them.";
const FILES = [
  HOOK_BODY_FILE,
  HOOK_FILE,
  POLICY_FILE,
  LOCK_FILE,
  "node_modules/.bin/pmcp",
  "node_modules/@modootoday/pmcp/dist/cli.js",
];
// What an inline script or a script file must not spell out; the bundle directory covers the
// three files in it.
const SPELLINGS = [
  LOCK_FILE,
  HOOK_DIRECTORY.split("/").at(-1)!,
  "hook-body.mjs",
];
const MAX_SCRIPT = 256 * 1024;
// How deep a script that runs another script is followed.
const MAX_NESTING = 3;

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
const FIND_WRITERS = new Set(["-delete", "-fprint", "-fprintf", "-fls"]);
// What find runs is judged by the program it runs.
const FIND_RUNS = new Set(["-exec", "-execdir", "-ok", "-okdir"]);

function findWrites(argv: readonly string[]): boolean {
  return argv.some(
    (word, at) =>
      FIND_WRITERS.has(word) ||
      (FIND_RUNS.has(word) && !READERS.has(basename(argv[at + 1] ?? ""))),
  );
}

export interface Guarded {
  readonly files: Set<string>;
  readonly dirs: Set<string>;
  readonly parents: Set<string>;
  // Directories whose every path is guarded.
  readonly trees: Set<string>;
  // Project roots whose installed pmcp binary/CLI is trusted.
  readonly roots: readonly string[];
  // What an inline script or a script file must not spell out.
  readonly spellings: readonly string[];
  // Whether an installed pmcp may write the set, as pmcp project writes the bundle.
  readonly trustPmcp: boolean;
  // Whether extracting or changing a repository in a directory above the set counts as a write;
  // off for the bundle, whose checkout is that directory.
  readonly into: boolean;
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
  const checkoutRoots = roots(input);
  for (const root of checkoutRoots) {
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
  return {
    files,
    dirs,
    parents,
    trees: new Set(),
    roots: checkoutRoots,
    spellings: SPELLINGS,
    trustPmcp: true,
    into: false,
  };
}

// Absolute files and trees guarded as the bundle is, with no program trusted to write them.
export function guardedPaths(
  fileList: readonly string[],
  treeList: readonly string[],
  spellings: readonly string[],
  into = true,
): Guarded {
  const files = new Set(fileList.flatMap((file) => [file, real(file)]));
  const trees = new Set(treeList.flatMap((tree) => [tree, real(tree)]));
  const parents = new Set<string>();
  for (const path of [...files, ...trees])
    for (let dir = dirname(path); ;) {
      parents.add(dir);
      const up = dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  return {
    files,
    dirs: new Set(),
    parents,
    trees,
    roots: [],
    spellings,
    trustPmcp: false,
    into,
  };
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
    // A recursive removal of a matching directory above the bundle removes it too.
    const targets = [
      ...protectedSet.files,
      ...protectedSet.dirs,
      ...protectedSet.trees,
      ...(down ? protectedSet.parents : []),
    ];
    if (targets.some((target) => pattern.test(target))) return true;
    const literal = path.slice(0, path.search(GLOB));
    return within(dirname(`${literal}x`), protectedSet.trees);
  }
  for (const candidate of new Set([path, real(path)])) {
    if (protectedSet.files.has(candidate) || protectedSet.dirs.has(candidate))
      return true;
    if (within(candidate, protectedSet.trees)) return true;
    if (down && protectedSet.parents.has(candidate)) return true;
  }
  return false;
}

function within(path: string, trees: ReadonlySet<string>): boolean {
  for (const tree of trees)
    if (path === tree || path.startsWith(`${tree}/`)) return true;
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

function spells(text: string, set: Guarded): boolean {
  return set.spellings.some((spelling) => text.includes(spelling));
}

// A script or a patch that spells a protected path out; one that cannot be read is not shown to.
function namesInFile(path: string, set: Guarded): boolean {
  try {
    const info = statSync(path);
    return (
      info.isFile() &&
      info.size <= MAX_SCRIPT &&
      spells(readFileSync(path, "utf8"), set)
    );
  } catch {
    return false;
  }
}

const BUN_CWD_FLAGS = new Set(["--cwd"]);
const BUN_PRELOAD_FLAGS = new Set(["--preload", "-r"]);
const BUN_VALUE_FLAGS = new Set([
  "--config",
  "-c",
  "--env-file",
  "--tsconfig-override",
  "--filter",
]);
const EVAL_FLAG = /^-(?:[ep]|-(?:eval|print))(?:=|$)/u;
const KNOWN_PMCP_COMMANDS = new Set([
  "project",
  "git",
  "sessions",
  "doctor",
  "status",
  "skills",
  "heavy",
  "validate",
  "list",
  "help",
  "--help",
  "-h",
  "--version",
  "-V",
]);

function isKnownPmcpCommand(args: readonly string[]): boolean {
  for (let at = 0; at < args.length; at += 1) {
    const word = args[at]!;
    if (word === "--config" || word === "-c") {
      at += 1;
      continue;
    }
    if (word.startsWith("--config=") || word.startsWith("-c=")) continue;
    if (
      word === "--help" ||
      word === "-h" ||
      word === "--version" ||
      word === "-V"
    )
      return true;
    if (word.startsWith("-")) continue;
    return KNOWN_PMCP_COMMANDS.has(word);
  }
  return false;
}

function findPackageJson(start: string): string | null {
  let current = resolve(start);
  for (;;) {
    const candidate = join(current, "package.json");
    if (exists(candidate)) return candidate;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function judgePackageScript(
  target: string,
  effectiveDir: string,
  set: Guarded,
  depth: number,
): boolean {
  const pkg = findPackageJson(effectiveDir);
  if (!pkg) return spells(target, set);
  let scripts: Record<string, unknown> | undefined;
  try {
    const parsed = JSON.parse(readFileSync(pkg, "utf8")) as {
      scripts?: Record<string, unknown>;
    };
    scripts = parsed.scripts;
  } catch {
    return true;
  }
  const scriptCmd = scripts?.[target];
  if (typeof scriptCmd !== "string") return spells(target, set);
  if (depth >= MAX_NESTING) return true;
  const read = readScript(scriptCmd);
  if ("error" in read) return spells(scriptCmd, set);
  return judge(read, dirname(pkg), set, depth + 1);
}

function judgeBun(
  args: readonly string[],
  dir: string,
  set: Guarded,
  depth: number,
): boolean {
  let effectiveDir = dir;
  let hasEval = false;
  const preloads: string[] = [];
  const positional: string[] = [];
  const evalCodes: string[] = [];

  for (let at = 0; at < args.length; at += 1) {
    const word = args[at]!;
    if (word === "--") {
      positional.push(...args.slice(at + 1));
      break;
    }
    const eq = word.indexOf("=");
    const flag = eq >= 0 ? word.slice(0, eq) : word;
    const inlineVal = eq >= 0 ? word.slice(eq + 1) : undefined;
    if (EVAL_FLAG.test(word)) {
      hasEval = true;
      if (inlineVal !== undefined) evalCodes.push(inlineVal);
      else if (at + 1 < args.length) {
        at += 1;
        evalCodes.push(args[at]!);
      }
      continue;
    }
    if (BUN_CWD_FLAGS.has(flag)) {
      const val = inlineVal ?? args[++at];
      if (val !== undefined) effectiveDir = expandPath(effectiveDir, val);
      continue;
    }
    if (BUN_PRELOAD_FLAGS.has(flag)) {
      const val = inlineVal ?? args[++at];
      if (val !== undefined) preloads.push(val);
      continue;
    }
    if (BUN_VALUE_FLAGS.has(flag)) {
      if (inlineVal === undefined) at += 1;
      continue;
    }
    if (word.startsWith("-")) continue;
    positional.push(word);
  }

  if (evalCodes.some((code) => spells(code, set))) return true;
  for (const file of preloads) {
    const path = expandPath(effectiveDir, file);
    if (exists(path) ? namesInFile(path, set) : spells(file, set)) return true;
  }
  if (!hasEval && positional[0] === "run") {
    const target = positional[1];
    if (!target) return false;
    const path = expandPath(effectiveDir, target);
    return exists(path)
      ? namesInFile(path, set)
      : judgePackageScript(target, effectiveDir, set, depth);
  }
  if (
    !hasEval &&
    positional[0] &&
    !exists(expandPath(effectiveDir, positional[0])) &&
    judgePackageScript(positional[0], effectiveDir, set, depth)
  )
    return true;
  for (const word of positional) {
    const path = expandPath(effectiveDir, word);
    if (exists(path) ? namesInFile(path, set) : spells(word, set)) return true;
  }
  return false;
}

// An interpreter writes what its code says: the words that are no file, and the script file
// it runs, are judged by what they name; a file given as data is only read (-i aside).
function interpreted(
  program: string,
  step: ShellStep,
  dir: string,
  set: Guarded,
  depth: number,
): boolean {
  const args = step.argv.slice(1);
  const inPlace = args.some((word) => /^-[A-Za-z]*i/u.test(word));
  if (inPlace && args.some((word) => hits(word, dir, set, false))) return true;
  if (program === "bun") return judgeBun(args, dir, set, depth);
  let script = true;
  for (const word of args) {
    if (word.startsWith("-")) {
      const eq = word.indexOf("=");
      if (eq >= 0 && EVAL_FLAG.test(word) && spells(word.slice(eq + 1), set))
        return true;
      continue;
    }
    const path = expandPath(dir, word);
    if (!exists(path)) {
      if (spells(word, set)) return true;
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
      if (namesInFile(path, set)) return true;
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
  // A link to a directory above the bundle lets a later word of the same command reach it.
  if (program === "ln") return words.some((word) => hits(word, dir, set, true));
  const destination = target ?? words.at(-1);
  const sources = target === undefined ? words.slice(0, -1) : words;
  // Moving a directory that holds the bundle takes it away.
  if (program === "mv" && sources.some((word) => hits(word, dir, set, true)))
    return true;
  if (destination === undefined) return false;
  if (hits(destination, dir, set, false)) return true;
  if (sources.some((word) => lands(word, destination, step.argv, dir, set)))
    return true;
  // Into a directory, the copy takes each source's name; that may be a bundle file's.
  return sources.some((word) =>
    hits(join(destination, basename(word)), dir, set, false),
  );
}

// A copy onto a directory above the bundle overwrites it when the source tree holds the same
// relative path, or, for rsync --delete, when the source lacks it.
function lands(
  source: string,
  destination: string,
  argv: readonly string[],
  dir: string,
  set: Guarded,
): boolean {
  if (!hits(destination, dir, set, true)) return false;
  if (argv.some((word) => word.startsWith("--delete"))) return true;
  const from = expandPath(dir, source);
  const whole =
    /\/\.?$/u.test(source) ||
    argv.some((word) => /^-[A-Za-z]*T|^--no-target-directory/u.test(word));
  const to = expandPath(dir, destination);
  for (const base of new Set([to, real(to)])) {
    const into = whole ? base : join(base, basename(from));
    for (const target of [...set.files, ...set.dirs, ...set.trees]) {
      const rest = relative(into, target);
      if (rest && !rest.startsWith("..") && !isAbsolute(rest))
        if (exists(join(from, rest))) return true;
    }
  }
  return false;
}

// The file a step runs as a shell script: `bash x.sh`, `source x.sh`, `. x.sh` or `./x.sh`.
function scriptOf(step: ShellStep, dir: string): string | undefined {
  const first = step.argv[0] ?? "";
  const name = basename(first);
  if (SHELLS.has(name) || name === "source" || name === ".")
    return operands(step.argv)
      .map((word) => expandPath(dir, word))
      .find((path) => exists(path));
  return first.includes("/") ? expandPath(dir, first) : undefined;
}

// A script file is read as a -c body is. One that is missing, too large or unreadable is not
// judged: it either fails to run or cannot be shown to the parser.
function runsBundleWriter(
  step: ShellStep,
  dir: string,
  set: Guarded,
  depth: number,
): boolean {
  const path = scriptOf(step, dir);
  if (path === undefined || depth >= MAX_NESTING) return false;
  let text: string;
  try {
    const info = statSync(path);
    if (!info.isFile() || info.size > MAX_SCRIPT) return false;
    text = readFileSync(path, "utf8");
  } catch {
    return false;
  }
  if (text.includes("\0")) return false;
  // A script for another language is judged by what it spells, as an interpreter's code is.
  const bang = text.startsWith("#!") ? text.split("\n")[0]!.split(/\s+/u) : [];
  if (bang.some((word) => INTERPRETERS.has(basename(word))))
    return spells(text, set);
  const read = readScript(text);
  if ("error" in read) return spells(text, set);
  return judge(read, dir, set, depth + 1);
}

function touchesBundle(
  step: ShellStep,
  cwd: string,
  set: Guarded,
  depth: number,
): boolean {
  const dir = resolve(cwd, step.dir);
  const program = basename(step.argv[0] ?? "");
  const argv = step.argv;
  if (program === "") return false;
  const pmcpSub = set.trustPmcp ? pmcpArgs(argv, dir, set.roots) : undefined;
  if (pmcpSub !== undefined && isKnownPmcpCommand(pmcpSub)) return false;
  if (runsBundleWriter(step, dir, set, depth)) return true;
  if (set.into && intoDirs(step).some((word) => hits(word, dir, set, true)))
    return true;
  if (program === "dd")
    return argv.some(
      (word) => word.startsWith("of=") && hits(word.slice(3), dir, set, false),
    );
  if (program === "xxd" && argv.some((word) => /^-[A-Za-z]*r/u.test(word)))
    return hits(operands(argv)[1] ?? "", dir, set, false);
  if (program === "tree") {
    const at = argv.findIndex((word) => /^-[A-Za-z]*o/u.test(word));
    return at >= 0 && hits(argv[at + 1] ?? "", dir, set, false);
  }
  if (program === "zip")
    return argv.some((word) => /^-[A-Za-z]*m/u.test(word))
      ? operands(argv).some((word) => hits(word, dir, set, true))
      : hits(operands(argv)[0] ?? "", dir, set, false);
  if (program === "git") {
    const sub = gitCall(argv).sub;
    // A gitignored bundle names no path a whole-tree clean, stash or checkout-index is given.
    const tree = wholeTreeTarget(step, dir);
    if (tree !== undefined && hits(tree, tree, set, true)) return true;
    // Without --hard, reset only moves the index; --staged alone does the same for restore.
    if (
      sub === "reset" &&
      !argv.some((word) => /^--(hard|merge|keep)$/u.test(word))
    )
      return false;
    if (
      sub === "restore" &&
      argv.some((word) => word === "--staged" || word === "-S") &&
      !argv.some((word) => word === "--worktree" || word === "-W")
    )
      return false;
    // A patch writes the files its text names, and the command line does not.
    if (sub === "apply" || sub === "am")
      return operands(argv).some((word) =>
        namesInFile(expandPath(dir, word), set),
      );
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
      findWrites(argv) &&
      operands(argv).some((word) => hits(word, dir, set, true))
    );
  if (INTERPRETERS.has(program))
    return interpreted(program, step, dir, set, depth);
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
  if (input.event !== "before_tool" || !input.tool) return {};
  return touches(input, guarded(input))
    ? { verdict: "deny", reason: REASON }
    : {};
}

// Whether a tool call can write, move or remove a path of the set.
export function touches(input: HookInput, set: Guarded): boolean {
  const tool = input.tool;
  if (!tool) return false;
  if (tool.kind === "edit")
    return tool.paths.some((path) =>
      hits(resolve(input.cwd, path), input.cwd, set, false),
    );
  if (tool.kind !== "shell") return false;
  const command = tool.command ?? "";
  const read = tool.steps
    ? { steps: tool.steps, redirects: tool.redirects ?? [] }
    : readScript(command);
  // A script the parser cannot read may still run its first lines: refuse it when it names one.
  if ("error" in read) return spells(command, set);
  return judge(read, input.cwd, set, 0);
}

function judge(
  read: { steps: readonly ShellStep[]; redirects: readonly ShellRedirect[] },
  cwd: string,
  set: Guarded,
  depth: number,
): boolean {
  const dirs = [
    resolve(cwd),
    ...new Set(read.steps.map((step) => resolve(cwd, step.dir))),
  ];
  if (redirectsInto(read.redirects, dirs, set)) return true;
  return read.steps.some(
    (step) =>
      redirectsInto(step.redirects, dirs, set) ||
      touchesBundle(step, cwd, set, depth),
  );
}

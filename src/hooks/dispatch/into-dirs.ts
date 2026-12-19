import { basename, isAbsolute, join } from "node:path";

import type { ShellStep } from "../contract.js";
import { gitCall } from "../shell/classify.js";

// Git subcommands that leave the working-tree files they run in as they were.
const GIT_READERS = new Set([
  "",
  "add",
  "blame",
  "cat-file",
  "commit",
  "describe",
  "diff",
  "for-each-ref",
  "grep",
  "help",
  "log",
  "ls-files",
  "ls-remote",
  "ls-tree",
  "push",
  "reflog",
  "rev-list",
  "rev-parse",
  "shortlog",
  "show",
  "show-ref",
  "status",
  "version",
]);

function valueOf(
  argv: readonly string[],
  short: string,
  long: string,
): string | undefined {
  for (const [index, word] of argv.entries()) {
    if (word === short || word === long) return argv[index + 1];
    if (word.startsWith(`${long}=`)) return word.slice(long.length + 1);
    if (short.length === 2 && word.startsWith(short) && word.length > 2)
      return word.slice(2);
  }
  return undefined;
}

function tarExtracts(argv: readonly string[]): boolean {
  const first = argv[1] ?? "";
  if (/^[A-Za-z]*x[A-Za-z]*$/u.test(first)) return true;
  return argv
    .slice(1)
    .some(
      (word) =>
        word === "--extract" ||
        word === "--get" ||
        /^-[A-Za-z]*x[A-Za-z]*$/u.test(word),
    );
}

function gitDirs(argv: readonly string[]): string[] {
  const call = gitCall(argv);
  if (GIT_READERS.has(call.sub)) return [];
  const base = call.dir || ".";
  const trees = argv.flatMap((word) => {
    const option = /^--(work-tree|git-dir)=(.+)$/u.exec(word);
    return option ? [option[2]!] : [];
  });
  if (call.sub !== "clone") return [base, ...trees];
  const rest = argv.slice(call.at + 1).filter((word) => !word.startsWith("-"));
  const source = rest[0] ?? "";
  const named = rest[1] ?? basename(source).replace(/\.git$/u, "");
  return [isAbsolute(named) ? named : join(base, named), ...trees];
}

// The directories a step writes files into, by what the program is told rather than by the
// paths it names: an archive extracted there, or a repository changed there.
export function intoDirs(step: ShellStep): string[] {
  const argv = step.argv;
  const program = basename(argv[0] ?? "");
  if (program === "tar" && tarExtracts(argv))
    return [valueOf(argv, "-C", "--directory") ?? "."];
  if (program === "unzip") {
    const listing = argv.some((word) => /^-[A-Za-z]*[lvtZ]/u.test(word));
    if (listing) return [];
    return [valueOf(argv, "-d", "--extract-dir") ?? "."];
  }
  if (program === "git") return gitDirs(argv);
  return [];
}

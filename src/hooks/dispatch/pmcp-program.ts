import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";

// Only an installed pmcp is trusted to write the bundle: a script that is merely named pmcp
// (./tools/pmcp) is judged like any other program, and so is the unscoped npm package of
// that name, which is another program.
const RUNNERS = new Set(["npx", "bunx"]);
const RUNNER_FLAGS = new Set([
  "-y",
  "--yes",
  "-q",
  "--quiet",
  "--silent",
  "--bun",
  "--no-install",
  "--prefer-offline",
  "--offline",
]);
const INTERPRETER_RUNNERS = new Set(["node", "nodejs", "bun"]);
const PACKAGE = "@modootoday/pmcp";
const INSTALLED_PATHS = [
  "node_modules/.bin/pmcp",
  `node_modules/${PACKAGE}/dist/cli.js`,
];

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function isInstalledPmcp(
  word: string,
  dir?: string,
  roots: readonly string[] = [],
): boolean {
  if (INSTALLED_PATHS.some((rel) => word === rel || word === `./${rel}`))
    return true;
  if (dir === undefined || roots.length === 0) return false;
  const resolved = resolve(dir, word);
  const realTarget = real(resolved);
  for (const root of roots) {
    for (const rel of INSTALLED_PATHS) {
      const candidate = join(root, rel);
      if (
        resolved === candidate ||
        realTarget === candidate ||
        realTarget === real(candidate)
      )
        return true;
    }
  }
  return false;
}

// The words after the pmcp program, or undefined when the step runs something else.
export function pmcpArgs(
  argv: readonly string[],
  dir?: string,
  roots: readonly string[] = [],
): readonly string[] | undefined {
  const first = argv[0] ?? "";
  if (first === "pmcp" || isInstalledPmcp(first, dir, roots))
    return argv.slice(1);
  if (RUNNERS.has(first)) {
    let at = 1;
    while (at < argv.length && RUNNER_FLAGS.has(argv[at]!)) at += 1;
    return argv[at] === PACKAGE ? argv.slice(at + 1) : undefined;
  }
  if (
    INTERPRETER_RUNNERS.has(first) &&
    isInstalledPmcp(argv[1] ?? "", dir, roots)
  )
    return argv.slice(2);
  return undefined;
}

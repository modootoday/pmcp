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
const INSTALLED_BIN = "node_modules/.bin/pmcp";
const INSTALLED_CLI = `node_modules/${PACKAGE}/dist/cli.js`;

function isInstalledPmcp(path: string): boolean {
  return (
    path === INSTALLED_BIN ||
    path.endsWith(`/${INSTALLED_BIN}`) ||
    path === INSTALLED_CLI ||
    path.endsWith(`/${INSTALLED_CLI}`)
  );
}

// The words after the pmcp program, or undefined when the step runs something else.
export function pmcpArgs(
  argv: readonly string[],
): readonly string[] | undefined {
  const first = argv[0] ?? "";
  if (first === "pmcp" || isInstalledPmcp(first)) return argv.slice(1);
  if (RUNNERS.has(first)) {
    let at = 1;
    while (at < argv.length && RUNNER_FLAGS.has(argv[at]!)) at += 1;
    return argv[at] === PACKAGE ? argv.slice(at + 1) : undefined;
  }
  if (INTERPRETER_RUNNERS.has(first) && isInstalledPmcp(argv[1] ?? ""))
    return argv.slice(2);
  return undefined;
}

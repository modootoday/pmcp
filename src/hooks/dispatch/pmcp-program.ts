// Only an installed pmcp is trusted to write the bundle: a script that is merely named pmcp
// (./tools/pmcp) is judged like any other program, and so is the unscoped npm package of
// that name, which is another program.
const RUNNERS = new Set(["npx", "bunx"]);
const PACKAGE = "@modootoday/pmcp";

// The words after the pmcp program, or undefined when the step runs something else.
export function pmcpArgs(
  argv: readonly string[],
): readonly string[] | undefined {
  const first = argv[0] ?? "";
  if (first === "pmcp" || first === "node_modules/.bin/pmcp")
    return argv.slice(1);
  if (first.endsWith("/node_modules/.bin/pmcp")) return argv.slice(1);
  if (RUNNERS.has(first) && argv[1] === PACKAGE) return argv.slice(2);
  return undefined;
}

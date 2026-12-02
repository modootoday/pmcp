// The projected hook.mjs. It turns on Node's compile cache before loading the body, so the
// body is compiled once per user rather than on every tool call. The cache is an optimisation
// only: when it is missing or unwritable the body runs exactly as it would without it.
// Builtins come from getBuiltinModule because an ESM import builds a facade over each module.
const { enableCompileCache } = process.getBuiltinModule("node:module");
const { homedir } = process.getBuiltinModule("node:os");
const { join, resolve, relative, isAbsolute, dirname, basename } =
  process.getBuiltinModule("node:path");
const { readFileSync, realpathSync, statSync } =
  process.getBuiltinModule("node:fs");

function cacheDirectory(): string {
  const base = process.env["XDG_CACHE_HOME"] || join(homedir(), ".cache");
  return join(base, "pmcp", "hook-compile");
}

if (process.env["PMCP_HOOK_COMPILE_CACHE"] !== "off") {
  try {
    enableCompileCache?.(cacheDirectory());
  } catch {
    // An unusable cache only costs the compile.
  }
}

const BODY = new URL("./hook-body.mjs", import.meta.url).href;
const root = join(import.meta.dirname, "../..");

// What a loader without its body can still do for a tool call: the repair, and what
// [hooks.failure] passes. policy.json is read unverified (the body does the check), which is
// why the bundle files are ones a session may not write.
const REPAIR =
  /^(?:(?:[\w.~-]*\/)*pmcp|npx (?:-y )?(?:@modootoday\/)?pmcp|bunx pmcp) project(?: --check)?$/u;

interface Call {
  tool: string[];
  command: string[];
  cwd: string[];
  paths: string[];
  patch?: string[];
  read: string[];
  edit: string[];
  shell: string[];
}

function pick(value: unknown, keys: readonly string[]): unknown {
  for (const key of keys) {
    let found: unknown = value;
    for (const part of key.split("."))
      found = (found as Record<string, unknown> | undefined)?.[part];
    if (found !== undefined) return found;
  }
  return undefined;
}

function inside(path: string, base: string): boolean {
  const rest = relative(base, path);
  return rest !== ".." && !rest.startsWith("../") && !isAbsolute(rest);
}

// An edit never reaches what restores the hook or what the repair runs: the bundle, its lock,
// the config holding [hooks.failure], dependencies, a program named pmcp and git's own files.
const GUARDED =
  /(?:^|\/)(?:node_modules|\.git|\.agents\/pmcp-hooks)(?:\/|$)|(?:^|\/)(?:pmcp|pmcp\.lock|pmcp\.toml)$/u;

// The path with symlinks resolved as far as it exists.
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return join(real(dirname(path)), basename(path));
  }
}

// Both as written and with symlinks followed, the path is in the desk and not a guarded one.
function editable(path: string, base: string): boolean {
  const where = resolve(base, path);
  return [
    [where, root],
    [real(where), real(root)],
  ].every(
    ([one, to]) => inside(one!, to!) && !GUARDED.test(relative(to!, one!)),
  );
}

// "repair", "read" or "edit" when the call goes through, otherwise a reason it does not.
function judge(runtime: string): string | null {
  const payload = JSON.parse(readFileSync(0, "utf8")) as unknown;
  const policy = JSON.parse(
    readFileSync(join(root, ".agents/pmcp-hooks/policy.json"), "utf8"),
  ) as {
    failure?: { pass?: string[] };
    failureCalls?: Record<string, Call>;
  };
  const table = policy.failureCalls ?? {};
  // A runtime can call through another one's projection: its own descriptor goes first and the
  // first one that knows the tool decides.
  const calls = [table[runtime], ...Object.values(table)].filter(Boolean);
  for (const call of calls as Call[]) {
    const verdict = judgeBy(call, payload, policy.failure?.pass ?? []);
    if (verdict !== undefined) return verdict;
  }
  return null;
}

// undefined when the descriptor does not know the tool.
function judgeBy(
  call: Call,
  payload: unknown,
  pass: readonly string[],
): string | null | undefined {
  const name = String(pick(payload, call.tool));
  if (call.shell.includes(name)) {
    const command = pick(payload, call.command);
    return typeof command === "string" && REPAIR.test(command.trim())
      ? "repair"
      : null;
  }
  if (call.read.includes(name)) return pass.includes("read") ? "read" : null;
  if (!call.edit.includes(name)) return undefined;
  if (!pass.includes("edit-own-worktree")) return null;
  const named = call.paths.flatMap((key) => {
    const value = pick(payload, [key]);
    return typeof value === "string" ? [value] : [];
  });
  const patch = call.patch ? pick(payload, call.patch) : undefined;
  if (typeof patch === "string")
    for (const line of patch.matchAll(
      /^\*\*\* (?:(?:Update|Add|Delete) File|Move to): (.+)$/gmu,
    ))
      named.push(line[1]!);
  const cwd = pick(payload, call.cwd);
  const base = typeof cwd === "string" ? cwd : root;
  // The checkout of a desk has a .git file; the main checkout has a directory.
  let linked = false;
  try {
    linked = statSync(join(root, ".git")).isFile();
  } catch {
    // Not a checkout this loader can tell; no edit passes.
  }
  return linked &&
    named.length > 0 &&
    named.every((path) => editable(path, base))
    ? "edit"
    : null;
}

try {
  const body = (await import(BODY)) as {
    main: (argv: readonly string[], root: string) => Promise<number>;
  };
  process.exitCode = await body.main(process.argv.slice(2), root);
} catch (error) {
  const cause = (error instanceof Error ? error.message : String(error)).split(
    "\n",
  )[0];
  const head = `pmcp hooks: the hook body did not load (${cause})`;
  // Only a tool call can be refused; other events pass so a session can still start.
  if (process.argv[3] !== "before_tool") {
    process.stderr.write(`${head}; passed\n`);
    process.exitCode = 0;
  } else {
    let allowed: string | null = null;
    try {
      allowed = judge(process.argv[2] ?? "");
    } catch {
      // A policy or payload this cannot read allows nothing.
    }
    process.stderr.write(
      allowed
        ? `${head}; passed (${allowed}) with a warning; run pmcp project to restore it\n`
        : `${head}; refused. pmcp project restores it, and that command and what [hooks.failure] passes still go through\n`,
    );
    process.exitCode = allowed ? 0 : 2;
  }
}

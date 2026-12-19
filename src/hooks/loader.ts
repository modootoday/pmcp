// Compile cache loader for hook-body.mjs; builtins use getBuiltinModule to avoid ESM facade cost.
const mod = (n: string) => process.getBuiltinModule(n as never);
const { enableCompileCache } = mod("node:module") as typeof import("node:module");
const { homedir } = mod("node:os") as typeof import("node:os");
const { join, resolve, relative, dirname, basename } = mod("node:path") as typeof import("node:path");
const { readFileSync, realpathSync, statSync } = mod("node:fs") as typeof import("node:fs");
const { argv, env, stderr, stdout } = process;

if (env["PMCP_HOOK_COMPILE_CACHE"] !== "off") {
  try {
    enableCompileCache?.(
      join(env["XDG_CACHE_HOME"] || join(homedir(), ".cache"), "pmcp", "hook-compile"),
    );
  } catch {}
}

const BODY = new URL("./hook-body.mjs", import.meta.url).href;
const root = join(import.meta.dirname, "../..");

// Repair commands and guarded paths that must stay uneditable (including parent climbs).
const REPAIR =
  /^(?:pmcp|(?:\.\/)?node_modules\/\.bin\/pmcp|npx (?:-y )?@modootoday\/pmcp|bunx @modootoday\/pmcp) project(?: --check)?$/u;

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
    const found = key
      .split(".")
      .reduce((acc, part) => (acc as Record<string, unknown> | undefined)?.[part], value);
    if (found !== undefined) return found;
  }
  return undefined;
}

// Guarded paths (including .. climbs out of root) must never be edited when the body fails.
const REFUSED =
  /^\.\.(?:\/|$)|(?:^|\/)(?:node_modules|\.git|\.agents\/pmcp-hooks)(?:\/|$)|(?:^|\/)(?:pmcp|pmcp\.lock|pmcp\.toml)$/u;

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return join(real(dirname(path)), basename(path));
  }
}

function editable(path: string, base: string): boolean {
  const where = resolve(base, path);
  return [
    [where, root],
    [real(where), real(root)],
  ].every(([one, to]) => !REFUSED.test(relative(to!, one!)));
}

function judge(runtime: string): string | null {
  const payload = JSON.parse(readFileSync(0, "utf8")) as unknown;
  const policy = JSON.parse(
    readFileSync(join(root, ".agents/pmcp-hooks/policy.json"), "utf8"),
  ) as {
    failure?: { pass?: string[] };
    failureCalls?: Record<string, Call>;
  };
  const table = policy.failureCalls ?? {};
  for (const call of [table[runtime], ...Object.values(table)].filter(Boolean) as Call[]) {
    const verdict = judgeBy(call, payload, policy.failure?.pass ?? []);
    if (verdict !== undefined) return verdict;
  }
  return null;
}

function judgeBy(
  call: Call,
  payload: unknown,
  pass: readonly string[],
): string | null | undefined {
  const name = String(pick(payload, call.tool));
  if (call.shell.includes(name)) {
    const cmd = pick(payload, call.command);
    return typeof cmd === "string" &&
      REPAIR.test(cmd.trim().replace(`${root}/`, "./"))
      ? "repair"
      : null;
  }
  if (call.read.includes(name)) return pass.includes("read") ? "read" : null;
  if (!call.edit.includes(name)) return undefined;
  if (!pass.includes("edit-own-worktree")) return null;
  const named = call.paths.flatMap((key) => {
    const v = pick(payload, [key]);
    return typeof v === "string" ? [v] : [];
  });
  const patch = call.patch ? pick(payload, call.patch) : undefined;
  if (typeof patch === "string")
    for (const line of patch.matchAll(
      /^\*\*\* (?:(?:Update|Add|Delete) File|Move to): (.+)$/gmu,
    ))
      named.push(line[1]!);
  const cwd = pick(payload, call.cwd);
  const base = typeof cwd === "string" ? cwd : root;
  let linked = false;
  try {
    linked = statSync(join(root, ".git")).isFile();
  } catch {}
  return linked &&
    named.length > 0 &&
    named.every((path) => editable(path, base))
    ? "edit"
    : null;
}

try {
  const body = (await import(BODY)) as {
    main: (args: readonly string[], dir: string) => Promise<number>;
  };
  process.exitCode = await body.main(argv.slice(2), root);
} catch (error) {
  const cause = (error instanceof Error ? error.message : String(error)).split(
    "\n",
  )[0];
  const head = `pmcp hooks: the hook body did not load (${cause})`;
  const [rt, ev] = argv.slice(2);
  if (ev !== "before_tool") {
    stderr.write(`${head}; passed\n`);
    process.exitCode = 0;
  } else {
    let allowed: string | null = null;
    try {
      allowed = judge(rt ?? "");
    } catch {}
    const msg = allowed
      ? `${head}; passed (${allowed}) with a warning; run pmcp project to restore it`
      : `${head}; refused. pmcp project restores it, and that command and what [hooks.failure] passes still go through`;
    stderr.write(`${msg}\n`);
    if (rt === "antigravity")
      stdout.write(
        `${JSON.stringify(allowed ? { decision: "allow" } : { decision: "deny", reason: msg })}\n`,
      );
    process.exitCode = allowed ? 0 : 2;
  }
}

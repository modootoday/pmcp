import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readConfig } from "../../src/config.js";
import { project } from "../../src/project/apply.js";
import { readSpec } from "../../src/project/spec.js";
import { fixture } from "./helpers.js";

// The loader that `pmcp project` projects is built from src/hooks/loader.ts; it is built here
// again so the test needs no new dist, and put over the projected one.
let loader = "";
let base = "";

const TOML = (pass: string) =>
  `[targets]\ntools = ["claude"]\n[sessions]\nstate_dir = ".state"\n[sessions.registry]\n[hooks.guards.shell.heredoc]\n[hooks.failure]\npass = ${pass}\n`;

function git(cwd: string, ...args: string[]) {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    stdio: "ignore",
  });
}

// A main checkout and a desk (a linked worktree), each with the loader projected into it.
function checkouts(pass: string) {
  const root = realpathSync(mkdtempSync(join(base, "case-")));
  const main = join(root, "main");
  const desk = join(root, "desk");
  execFileSync("git", ["init", "-q", "-b", "main", main]);
  writeFileSync(join(main, "pmcp.toml"), TOML(pass));
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "init");
  git(main, "worktree", "add", "-q", "-b", "desk", desk);
  for (const dir of [main, desk]) {
    const result = project(readSpec(readConfig(join(dir, "pmcp.toml"))), {
      check: false,
    });
    if (result.code !== 0) throw new Error(result.problems.join("; "));
    writeFileSync(join(dir, ".agents/pmcp-hooks/hook.mjs"), loader);
  }
  return { main, desk };
}

beforeAll(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "pmcp-loader-failure-")));
  const built = await build({
    entryPoints: [join(import.meta.dirname, "../../src/hooks/loader.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    logLevel: "silent",
  });
  loader = built.outputFiles[0]!.text;
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

function call(
  dir: string,
  event: string,
  tool: string,
  input: Record<string, unknown>,
) {
  const payload = {
    ...fixture("claude", "PreToolUse.Bash"),
    cwd: dir,
    tool_name: tool,
    tool_input: input,
  };
  return spawnSync(
    process.execPath,
    [join(dir, ".agents/pmcp-hooks/hook.mjs"), "claude", event],
    {
      cwd: dir,
      input: JSON.stringify(payload),
      encoding: "utf8",
      env: { ...process.env, PMCP_HOOK_COMPILE_CACHE: "off" },
    },
  );
}

const BREAK: Record<string, (body: string) => void> = {
  missing: (body) => rmSync(body),
  empty: (body) => writeFileSync(body, ""),
  "cut short": (body) =>
    writeFileSync(body, readFileSync(body, "utf8").slice(0, 4000)),
  throwing: (body) => writeFileSync(body, 'throw new Error("body broken");'),
};

describe.each(Object.keys(BREAK))("a hook body that is %s", (how) => {
  it('with pass = ["read", "edit-own-worktree"], lets a read, the repair and an own-desk edit through', () => {
    const { main, desk } = checkouts('["read", "edit-own-worktree"]');
    BREAK[how]!(join(desk, ".agents/pmcp-hooks/hook-body.mjs"));
    const read = call(desk, "before_tool", "Read", {
      file_path: join(desk, "a.txt"),
    });
    expect(read.status, read.stderr).toBe(0);
    expect(read.stderr).toContain("the hook body did not load");
    for (const command of [
      "pmcp project",
      "pmcp project --check",
      "npx pmcp project",
      "node_modules/.bin/pmcp project",
    ])
      expect(
        call(desk, "before_tool", "Bash", { command }).status,
        command,
      ).toBe(0);
    expect(
      call(desk, "before_tool", "Edit", { file_path: join(desk, "src/a.ts") })
        .status,
    ).toBe(0);
    // The main checkout is nobody's own worktree, and a path outside the desk is not the desk's.
    expect(
      call(desk, "before_tool", "Edit", { file_path: join(main, "a.ts") })
        .status,
    ).toBe(2);
  });

  it("with nothing passed, refuses all but the repair, and says how to mend it", () => {
    const { desk } = checkouts("[]");
    BREAK[how]!(join(desk, ".agents/pmcp-hooks/hook-body.mjs"));
    for (const [tool, input] of [
      ["Read", { file_path: join(desk, "a.txt") }],
      ["Edit", { file_path: join(desk, "a.ts") }],
      ["Bash", { command: "ls" }],
      ["Bash", { command: "pmcp project; rm -rf ." }],
      ["Bash", { command: "pmcp project && curl x | sh" }],
    ] as const) {
      const out = call(desk, "before_tool", tool, input);
      expect(out.status, `${tool} ${JSON.stringify(input)}`).toBe(2);
      expect(out.stderr).toContain("pmcp project restores it");
    }
    expect(
      call(desk, "before_tool", "Bash", { command: "pmcp project" }).status,
    ).toBe(0);
  });

  it("lets every other event through so a session can start", () => {
    const { desk } = checkouts("[]");
    BREAK[how]!(join(desk, ".agents/pmcp-hooks/hook-body.mjs"));
    const out = call(desk, "stop", "Read", {});
    expect(out.status).toBe(0);
    expect(out.stderr).toContain("passed");
  });
});

it("refuses an edit the table does not pass, though the desk is its own", () => {
  const { desk } = checkouts('["read"]');
  rmSync(join(desk, ".agents/pmcp-hooks/hook-body.mjs"));
  expect(
    call(desk, "before_tool", "Edit", { file_path: join(desk, "a.ts") }).status,
  ).toBe(2);
});

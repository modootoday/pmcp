import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, type TestContext } from "vitest";

import { climbCommand } from "../../../src/hooks/runtimes/climb.js";
import { RUNTIMES } from "../../../src/hooks/runtimes/index.js";

function scratch(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pmcp-climb-")));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "pmcp.toml"), "");
  mkdirSync(join(root, ".agents/pmcp-hooks"), { recursive: true });
  writeFileSync(join(root, ".agents/pmcp-hooks/hook.mjs"), "");
  mkdirSync(join(root, "a/b"), { recursive: true });
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "pmcp-none-")));
  t.onTestFinished(() => rmSync(outside, { recursive: true, force: true }));
  return { root, outside };
}

const sh = (command: string, cwd: string, env: Record<string, string> = {}) =>
  spawnSync("sh", ["-c", command], {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
  });

describe("projected hooks find the project from their real directory", () => {
  it("ignores a stale inherited PWD", (t) => {
    const { root, outside } = scratch(t);
    const run = sh(climbCommand("pwd -P"), join(root, "a/b"), {
      PWD: outside,
    });
    expect(run.status).toBe(0);
    expect(run.stdout.trim()).toBe(root);
  });

  it("says so on stderr outside a project and keeps the runtime's silent answer", (t) => {
    const { outside } = scratch(t);
    const allow = `printf '%s\\n' '{"decision":"allow"}'`;
    const run = sh(climbCommand("pwd -P", allow), outside);
    expect(run.status).toBe(0);
    expect(run.stderr).toMatch(
      /pmcp: no projected hooks at or above the working directory; hook skipped/u,
    );
    expect(JSON.parse(run.stdout)).toEqual({ decision: "allow" });
  });

  it("stops at a projected bundle when pmcp.toml is gone", (t) => {
    const { root } = scratch(t);
    rmSync(join(root, "pmcp.toml"));
    const run = sh(climbCommand("pwd -P"), join(root, "a/b"));
    expect(run.status).toBe(0);
    expect(run.stdout.trim()).toBe(root);
  });

  it("exits 2 when a fail-closed hook cannot start, and 0 after it passes", (t) => {
    const { root } = scratch(t);
    const cwd = join(root, "a/b");
    const failed = sh(climbCommand("false", undefined, undefined, true), cwd);
    expect(failed.status).toBe(2);
    const passed = sh(climbCommand("true", undefined, undefined, true), cwd);
    expect(passed.status).toBe(0);
    expect(passed.stderr).toBe("");
    expect(sh(climbCommand("false"), cwd).status).toBe(1);
  });

  it("walks past a nested pmcp.toml whose directory holds no bundle", (t) => {
    const { root } = scratch(t);
    writeFileSync(join(root, "a/pmcp.toml"), "");
    writeFileSync(join(root, "a/pmcp.lock"), '{"outputs":[]}\n');
    for (const failClosed of [false, true]) {
      const run = sh(
        climbCommand("pwd -P", undefined, undefined, failClosed),
        join(root, "a/b"),
      );
      expect(run.status).toBe(0);
      expect(run.stdout.trim()).toBe(root);
    }
  });

  it("refuses a tool call where pmcp.lock lists the bundle but it is gone", (t) => {
    const { root } = scratch(t);
    rmSync(join(root, ".agents"), { recursive: true });
    writeFileSync(
      join(root, "pmcp.lock"),
      '{"outputs":[{"path":".agents/pmcp-hooks/hook.mjs"}]}\n',
    );
    const cwd = join(root, "a/b");
    const refused = sh(climbCommand("pwd -P", undefined, undefined, true), cwd);
    expect(refused.status).toBe(2);
    expect(refused.stdout).toBe("");
    expect(refused.stderr).toContain("pmcp.lock lists it");
    const skipped = sh(climbCommand("pwd -P"), cwd);
    expect(skipped.status).toBe(0);
    expect(skipped.stdout).toBe("");
    expect(skipped.stderr).toContain("hook skipped");
  });

  it("skips a tool call where no project up the tree has a bundle", (t) => {
    const { outside } = scratch(t);
    writeFileSync(join(outside, "pmcp.toml"), "");
    const run = sh(climbCommand("true", undefined, undefined, true), outside);
    expect(run.status).toBe(0);
    expect(run.stderr).toContain("hook skipped");
  });

  it("starts from a directory the runtime names, as grok does", (t) => {
    const { root, outside } = scratch(t);
    const command = climbCommand(
      "pwd -P",
      undefined,
      '"${GROK_WORKSPACE_ROOT:-.}"',
    );
    const run = sh(command, outside, { GROK_WORKSPACE_ROOT: join(root, "a") });
    expect(run.stdout.trim()).toBe(root);
  });

  it("gives Gemini a command with no $NAME, so its trusted identity cannot change", () => {
    const plan = {
      bindings: [
        { event: "before_tool" as const, native: "BeforeTool", timeoutSec: 10 },
      ],
    };
    const command = JSON.stringify(RUNTIMES.gemini.project(plan));
    expect(command).not.toMatch(/\$[A-Za-z_{]/u);
    for (const id of ["codex", "antigravity", "grok", "gemini"] as const) {
      const entries = JSON.stringify(
        RUNTIMES[id].project({
          bindings: plan.bindings.map((b) => ({
            ...b,
            native: RUNTIMES[id].nativeEvent("before_tool")!,
          })),
        }),
      );
      expect(entries).not.toMatch(/\$PWD/u);
    }
  });
});

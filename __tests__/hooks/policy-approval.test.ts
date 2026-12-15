import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, type TestContext } from "vitest";

import { Ui } from "../../src/cli/ui.js";
import { dispatch } from "../../src/commands/index.js";
import { readConfig } from "../../src/config.js";
import type { RuntimeId } from "../../src/hooks/contract.js";
import { RUNTIMES } from "../../src/hooks/runtimes/index.js";
import { project } from "../../src/project/apply.js";
import { readSpec } from "../../src/project/spec.js";
import { policyApprovalDir } from "../../src/sessions/state-dir.js";

const toml = (mode: string) =>
  [
    '[targets]\ntools = ["claude", "codex"]\n',
    '[sessions]\nstate_dir = ".state"\n',
    `[hooks.guards.shell.heredoc]\nmode = "${mode}"\n`,
  ].join("\n");

function workspace(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "pmcp-approved-hook-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  t.onTestFinished(() =>
    rmSync(policyApprovalDir(root), { recursive: true, force: true }),
  );
  const write = (mode: string) =>
    writeFileSync(join(root, "pmcp.toml"), toml(mode));
  // What a session can do without pmcp project: bring back older bundle files, say from git.
  const ungated = () => {
    const result = project(readSpec(readConfig(join(root, "pmcp.toml"))), {
      check: false,
    });
    if (result.backup)
      t.onTestFinished(() =>
        rmSync(result.backup!, { recursive: true, force: true }),
      );
  };
  const approve = async () => {
    const ui = new Ui({
      stdout: { write: () => undefined },
      stderr: { write: () => undefined },
    });
    const code = await dispatch(["project"], {
      cwd: root,
      env: { HOME: root, CLAUDECODE: "1" },
      ui,
    });
    expect(code).toBe(0);
  };
  return { root, write, ungated, approve };
}

function call(
  root: string,
  runtime: RuntimeId,
  event: "before_tool" | "session_start",
  command?: string,
) {
  const adapter = RUNTIMES[runtime];
  const payload = adapter.synthetic({
    cwd: root,
    session: "abcd1234-session",
    event: adapter.nativeEvent(event)!,
    ...(command === undefined ? {} : { command, tool: "shell" }),
  });
  const run = spawnSync(
    process.execPath,
    [join(root, ".agents/pmcp-hooks/hook.mjs"), runtime, event],
    { cwd: root, input: JSON.stringify(payload), encoding: "utf8" },
  );
  return { verdict: adapter.readVerdict(run.stdout), stdout: run.stdout };
}

describe("the hook against the operator-approved policy", () => {
  it("refuses every call but a bare pmcp project when the policy differs", async (t) => {
    const w = workspace(t);
    w.write("deny");
    await w.approve();
    w.write("off");
    w.ungated();
    for (const runtime of ["claude", "codex"] as const) {
      const refused = call(w.root, runtime, "before_tool", "ls");
      expect(refused.verdict, runtime).toBe("deny");
      expect(refused.stdout).toContain(
        "differs from the one the operator approved",
      );
      expect(call(w.root, runtime, "before_tool", "pmcp project").verdict).toBe(
        "allow",
      );
      for (const command of [
        "pmcp project --check",
        "pmcp project && ls",
        "X=1 pmcp project",
        "./pmcp project",
      ])
        expect(
          call(w.root, runtime, "before_tool", command).verdict,
          command,
        ).toBe("deny");
    }
    expect(call(w.root, "claude", "session_start").stdout).toContain(
      "differs from the one the operator approved",
    );
  });

  it("refuses the same way when policy.json is gone and a record exists", async (t) => {
    const w = workspace(t);
    w.write("deny");
    await w.approve();
    rmSync(join(w.root, ".agents/pmcp-hooks/policy.json"));
    const refused = call(w.root, "claude", "before_tool", "ls");
    expect(refused.verdict).toBe("deny");
    expect(refused.stdout).toContain("operator approved");
    expect(call(w.root, "claude", "before_tool", "pmcp project").verdict).toBe(
      "allow",
    );
  });

  it("judges as before once the policy matches the record again", async (t) => {
    const w = workspace(t);
    w.write("deny");
    await w.approve();
    expect(call(w.root, "claude", "before_tool", "ls").verdict).toBe("allow");
    expect(call(w.root, "claude", "session_start").stdout).not.toContain(
      "approved",
    );
  });

  it("works as before without a record and says so at session start", (t) => {
    const w = workspace(t);
    w.write("deny");
    w.ungated();
    expect(call(w.root, "claude", "before_tool", "ls").verdict).toBe("allow");
    expect(call(w.root, "claude", "session_start").stdout).toContain(
      "not yet approved on this host",
    );
  });
});

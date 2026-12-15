import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, type TestContext } from "vitest";

import { Ui } from "../src/cli/ui.js";
import { dispatch } from "../src/commands/index.js";
import { guardWeakening } from "../src/project/guard-weakening.js";
import { policyApprovalDir } from "../src/sessions/state-dir.js";
import { operatorToken } from "./operator-token.js";

const policy = (over: Record<string, unknown> = {}) => ({
  targets: ["claude", "codex"] as const,
  guards: [
    { id: "shell.in_place_edit", mode: "deny" as const, options: {} },
    { id: "shell.heredoc", mode: "ask" as const, options: {} },
  ],
  custom: [
    {
      name: "policy",
      command: ["node", "g.mjs"],
      event: "before_shell" as const,
      targets: ["claude" as const],
      timeoutMs: 1000,
    },
  ],
  lowering: { codex: { ask: "deny" as const } },
  ...over,
});

describe("guardWeakening", () => {
  it("finds nothing on a first projection or an unchanged policy", () => {
    expect(guardWeakening(null, policy() as never)).toEqual([]);
    expect(guardWeakening(policy() as never, policy() as never)).toEqual([]);
  });

  it("names a lowered, removed or custom guard, a dropped target and a weaker ask fallback", () => {
    const next = policy({
      targets: ["claude"],
      guards: [{ id: "shell.in_place_edit", mode: "off", options: {} }],
      custom: [{ ...policy().custom[0], mode: "warn" }],
      lowering: { codex: { ask: "warn" } },
    });
    expect(guardWeakening(policy() as never, next as never)).toEqual([
      "shell.in_place_edit deny -> off",
      "shell.heredoc ask -> off",
      "custom.policy deny -> warn",
      "targets: codex removed",
      "codex ask fallback deny -> warn",
    ]);
  });

  it("does not count a stronger mode or a new guard", () => {
    const next = policy({
      guards: [
        { id: "shell.in_place_edit", mode: "deny", options: {} },
        { id: "shell.heredoc", mode: "graded", options: {} },
        { id: "shell.stdin_interpreter", mode: "warn", options: {} },
      ],
    });
    expect(guardWeakening(policy() as never, next as never)).toEqual([]);
  });

  it("counts a new emergency off switch, which may name a file that exists", () => {
    const next = policy({ emergencyOffFile: "package.json" });
    expect(guardWeakening(policy() as never, next as never)).toEqual([
      "emergency_off_file -> package.json",
    ]);
    expect(guardWeakening(next as never, next as never)).toEqual([]);
  });

  it("counts every guard when the bundle goes away", () => {
    expect(guardWeakening(policy() as never, null)).toHaveLength(5);
  });
});

function project(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), "pmcp-weakening-"));
  t.onTestFinished(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "project");
  mkdirSync(root);
  const operator = operatorToken(base);
  const write = (mode: string) =>
    writeFileSync(
      join(root, "pmcp.toml"),
      `[targets]\ntools = ["claude"]\n[hooks.guards.shell.in_place_edit]\nmode = "${mode}"\n${operator.toml}`,
    );
  const runAs = async (env: Record<string, string>) => {
    let output = "";
    const capture = { write: (text: string) => void (output += text) };
    const ui = new Ui({ stdout: capture, stderr: capture });
    const code = await dispatch(["project"], {
      cwd: root,
      env: { HOME: root, ...env },
      ui,
    });
    return { code, output };
  };
  const policyText = () =>
    readFileSync(join(root, ".agents/pmcp-hooks/policy.json"), "utf8");
  // Without the approved record, the lock-pinned policy on disk is what a projection is weighed against.
  const forget = () =>
    rmSync(policyApprovalDir(root), { recursive: true, force: true });
  t.onTestFinished(forget);
  return {
    forget,
    write,
    policyText,
    agent: () => runAs({ CLAUDECODE: "1" }),
    operator: () => runAs(operator.env),
  };
}

describe("pmcp project that weakens a guard", () => {
  it("is refused inside an agent session and leaves policy.json as it was", async (t) => {
    const { forget, write, policyText, agent } = project(t);
    write("deny");
    expect((await agent()).code).toBe(0);
    forget();
    const before = policyText();
    write("off");
    const refused = await agent();
    expect(refused.code).toBe(1);
    expect(refused.output).toContain(
      "pmcp project that weakens guards (shell.in_place_edit deny -> off) is the operator's to run",
    );
    expect(policyText()).toBe(before);
  });

  it("runs for the operator and says which guard it weakens", async (t) => {
    const { write, policyText, agent, operator } = project(t);
    write("deny");
    expect((await agent()).code).toBe(0);
    write("warn");
    const run = await operator();
    expect(run.code).toBe(0);
    expect(run.output).toContain(
      "guard weakened: shell.in_place_edit deny -> warn",
    );
    expect(policyText()).toContain('"warn"');
  });

  it("lets a session make a guard stronger on a host with no approved record", async (t) => {
    const { forget, write, policyText, agent } = project(t);
    write("warn");
    expect((await agent()).code).toBe(0);
    forget();
    write("deny");
    expect((await agent()).code).toBe(0);
    expect(policyText()).toContain('"deny"');
  });
});

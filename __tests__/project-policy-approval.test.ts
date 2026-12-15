import {
  existsSync,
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
import { sha256 } from "../src/hooks/compiled.js";
import { readRecord } from "../src/project/policy-approval/record.js";
import { policyApprovalDir } from "../src/sessions/state-dir.js";
import { operatorToken } from "./operator-token.js";

const POLICY = ".agents/pmcp-hooks/policy.json";

function project(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), "pmcp-approval-"));
  t.onTestFinished(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "project");
  mkdirSync(root);
  t.onTestFinished(() =>
    rmSync(policyApprovalDir(root), { recursive: true, force: true }),
  );
  const operator = operatorToken(base);
  const write = (mode: string, operatorTable = operator.toml) =>
    writeFileSync(
      join(root, "pmcp.toml"),
      `[targets]\ntools = ["claude"]\n[hooks.guards.shell.in_place_edit]\nmode = "${mode}"\n${operatorTable}`,
    );
  const run = async (args: string[], env: Record<string, string>) => {
    let output = "";
    const capture = { write: (text: string) => void (output += text) };
    const ui = new Ui({ stdout: capture, stderr: capture });
    const code = await dispatch(args, {
      cwd: root,
      env: { HOME: root, ...env },
      ui,
    });
    return { code, output };
  };
  const agentEnv = { CLAUDECODE: "1" };
  return {
    root,
    write,
    operatorToml: operator.toml,
    policyText: () => readFileSync(join(root, POLICY), "utf8"),
    record: () => readRecord(policyApprovalDir(root)),
    agent: (args: string[] = ["project"], env: Record<string, string> = {}) =>
      run(args, { ...agentEnv, ...env }),
    operator: (args: string[] = ["project"]) => run(args, operator.env),
    operatorEnv: operator.env,
  };
}

describe("the operator-approved policy record", () => {
  it("is written by a first projection, and an unchanged policy asks nothing", async (t) => {
    const p = project(t);
    p.write("deny");
    expect(p.record()).toBeNull();
    expect((await p.agent()).code).toBe(0);
    const record = p.record();
    expect(record?.how).toBe("first");
    expect(record?.sha256).toBe(sha256(p.policyText()));
    expect((await p.agent()).code).toBe(0);
    expect(p.record()?.approvedAt).toBe(record?.approvedAt);
  });

  it("refuses a changed policy inside an agent session, even a stronger one", async (t) => {
    const p = project(t);
    p.write("warn");
    expect((await p.agent()).code).toBe(0);
    const before = p.policyText();
    p.write("deny");
    const refused = await p.agent();
    expect(refused.code).toBe(1);
    expect(refused.output).toContain(
      "pmcp project that changes the operator-approved guard policy is the operator's to run",
    );
    expect(p.policyText()).toBe(before);
  });

  it("is updated by the operator's run, which names what it weakens", async (t) => {
    const p = project(t);
    p.write("deny");
    expect((await p.agent()).code).toBe(0);
    p.write("warn");
    const run = await p.operator();
    expect(run.code).toBe(0);
    expect(run.output).toContain(
      "guard weakened: shell.in_place_edit deny -> warn",
    );
    expect(p.record()?.how).toBe("operator");
    expect(p.record()?.sha256).toBe(sha256(p.policyText()));
  });

  it("checks the operator as the record says, not as the working pmcp.toml says", async (t) => {
    const p = project(t);
    p.write("deny", "");
    expect((await p.agent()).code).toBe(0);
    const before = p.policyText();
    p.write("off");
    const refused = await p.agent(["project"], p.operatorEnv);
    expect(refused.code).toBe(1);
    expect(refused.output).toContain("inside an agent session");
    expect(p.policyText()).toBe(before);
  });

  it("keeps the record's operator settings while the policy is unchanged", async (t) => {
    const p = project(t);
    p.write("deny", "");
    expect((await p.agent()).code).toBe(0);
    p.write("deny");
    expect(p.record()?.operator).toEqual({ via: "tty" });
  });

  it("holds doctor --fix to the same gate", async (t) => {
    const p = project(t);
    p.write("deny");
    expect((await p.agent()).code).toBe(0);
    const before = p.policyText();
    p.write("off");
    const run = await p.agent(["doctor", "--fix"]);
    expect(run.code).not.toBe(0);
    expect(run.output).toContain("is the operator's to run");
    expect(p.policyText()).toBe(before);
  });

  it("leaves the sources alone when project remove is refused", async (t) => {
    const p = project(t);
    mkdirSync(join(p.root, ".agents/skills/notes"), { recursive: true });
    writeFileSync(
      join(p.root, ".agents/skills/notes/SKILL.md"),
      "---\nname: notes\ndescription: Notes.\n---\n\nBody.\n",
    );
    p.write("deny");
    expect((await p.agent()).code).toBe(0);
    p.write("off");
    const run = await p.agent(["project", "remove", "notes"]);
    expect(run.code).not.toBe(0);
    expect(existsSync(join(p.root, ".agents/skills/notes/SKILL.md"))).toBe(
      true,
    );
  });

  it("lets a session put back a removed policy.json and lock that the record approves", async (t) => {
    const p = project(t);
    p.write("deny");
    expect((await p.agent()).code).toBe(0);
    const before = p.policyText();
    rmSync(join(p.root, POLICY));
    rmSync(join(p.root, "pmcp.lock"));
    expect((await p.agent()).code).toBe(0);
    expect(p.policyText()).toBe(before);
  });

  it("refuses a policy removed with the record still in place", async (t) => {
    const p = project(t);
    p.write("deny");
    expect((await p.agent()).code).toBe(0);
    rmSync(join(p.root, POLICY));
    rmSync(join(p.root, "pmcp.lock"));
    p.write("off");
    expect((await p.agent()).code).toBe(1);
  });

  it("does not trust a record whose policy copy was changed", async (t) => {
    const p = project(t);
    p.write("deny");
    expect((await p.agent()).code).toBe(0);
    writeFileSync(join(policyApprovalDir(p.root), "policy.json"), "{}\n");
    expect(p.record()?.sha256).toBeNull();
    expect((await p.agent()).code).toBe(1);
    expect((await p.operator()).code).toBe(0);
    expect(p.record()?.sha256).toBe(sha256(p.policyText()));
  });
});

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, type TestContext } from "vitest";

import { systemFindings } from "../../src/commands/doctor/system.js";
import {
  installSystem,
  renderSystem,
  systemTierState,
  writeRendered,
} from "../../src/system/index.js";
import { readSystemSettings } from "../../src/system/settings.js";

const SELF = { uid: process.getuid!(), gid: process.getgid!() };

function installed(t: TestContext): string {
  const base = mkdtempSync(join(tmpdir(), "pmcp-tier-"));
  t.onTestFinished(() => rmSync(base, { recursive: true, force: true }));
  const source = join(base, "render");
  const root = join(base, "root");
  writeRendered(
    source,
    renderSystem(readSystemSettings({ home: "/home/agent" })),
  );
  installSystem({ source, root, uid: 0, owner: SELF, dryRun: false });
  return root;
}

describe("the system tier doctor reads", () => {
  it("is absent without /etc/pmcp/policy.json", (t) => {
    const root = mkdtempSync(join(tmpdir(), "pmcp-tier-"));
    t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const state = systemTierState(root, SELF.uid);
    expect(state).toMatchObject({ present: false, valid: false });
    expect(systemFindings(state, true)).toEqual([
      expect.objectContaining({ tool: "system", status: "skip" }),
    ]);
  });

  it("is valid when every file and directory is owned and not writable by others", (t) => {
    const root = installed(t);
    const state = systemTierState(root, SELF.uid);
    expect(state.problems).toEqual([]);
    expect(state.valid).toBe(true);
    expect(state.policySha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(state.managedOnly).toEqual(["claude", "codex"]);
    const findings = systemFindings(state, true);
    expect(findings.map((finding) => finding.status)).toEqual(["ok", "ok"]);
    expect(findings[1]!.detail).toContain("redundant");
  });

  it("is no system tier when a file or directory is writable by group or others", (t) => {
    const root = installed(t);
    chmodSync(join(root, "etc/claude-code/managed-settings.d"), 0o775);
    const state = systemTierState(root, SELF.uid);
    expect(state.valid).toBe(false);
    expect(state.problems).toEqual([
      "/etc/claude-code/managed-settings.d is writable by group or others",
    ]);
    expect(systemFindings(state, true)[0]!.detail).toMatch(/^no system tier/u);
  });

  it("is no system tier when a file there is owned by another user", (t) => {
    const root = installed(t);
    writeFileSync(join(root, "etc/codex/extra.toml"), "");
    chmodSync(join(root, "etc/codex/extra.toml"), 0o644);
    const state = systemTierState(root, SELF.uid + 1);
    expect(state.valid).toBe(false);
    expect(state.problems[0]).toMatch(/is owned by uid \d+$/u);
  });
});

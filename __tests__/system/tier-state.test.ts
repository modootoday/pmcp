import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, type TestContext } from "vitest";

import { systemFindings } from "../../src/commands/doctor/system.js";
import { systemTierState } from "../../src/system/index.js";
import { scratchHost, SELF } from "./scratch-host.js";

function installed(t: TestContext): string {
  const host = scratchHost(t, { home: "/home/agent" });
  host.install();
  return host.root;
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

  it("is valid when installed as rendered and every file and directory is owned and not writable by others", (t) => {
    const root = installed(t);
    const state = systemTierState(root, SELF.uid);
    expect(state.problems).toEqual([]);
    expect(state.valid).toBe(true);
    expect(state.policySha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(state.managedOnly).toEqual(["claude", "codex"]);
    expect(state.floor?.system?.node).toBe("/usr/bin/node");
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

  it("is no system tier when the hook differs from what install wrote", (t) => {
    const root = installed(t);
    writeFileSync(join(root, "etc/pmcp/hook.mjs"), "process.exit(0);\n");
    const state = systemTierState(root, SELF.uid);
    expect(state.valid).toBe(false);
    expect(state.problems).toEqual([
      "/etc/pmcp/hook.mjs differs from what install wrote",
    ]);
  });

  it("is no system tier when the manifest is gone", (t) => {
    const root = installed(t);
    rmSync(join(root, "etc/pmcp/manifest.json"));
    expect(systemTierState(root, SELF.uid).problems).toEqual([
      "/etc/pmcp/manifest.json is absent",
    ]);
  });

  it("is no system tier when a managed file lets a failing hook through", (t) => {
    const root = installed(t);
    const file = join(root, "etc/claude-code/managed-settings.d/50-pmcp.json");
    writeFileSync(
      file,
      readFileSync(file, "utf8").replaceAll(
        '"onFailure": "block"',
        '"onFailure": "allow"',
      ),
    );
    const codex = join(root, "etc/codex/requirements.toml");
    writeFileSync(
      codex,
      readFileSync(codex, "utf8").replace(
        "allow_managed_hooks_only = true",
        "",
      ),
    );
    const state = systemTierState(root, SELF.uid);
    expect(state.problems).toEqual(
      expect.arrayContaining([
        "/etc/claude-code/managed-settings.d/50-pmcp.json has no hook with onFailure block",
        "/etc/codex/requirements.toml does not set allow_managed_hooks_only",
      ]),
    );
    expect(state.managedOnly).toEqual([]);
  });

  it("is no system tier when /etc/claude-code is gone and claude is a target", (t) => {
    const root = installed(t);
    rmSync(join(root, "etc/claude-code"), { recursive: true });
    expect(systemTierState(root, SELF.uid).problems).toEqual([
      "/etc/claude-code/managed-settings.d/50-pmcp.json is absent",
    ]);
  });

  it("is no system tier when the node is writable by others", (t) => {
    const root = installed(t);
    chmodSync(join(root, "usr/bin/node"), 0o777);
    expect(systemTierState(root, SELF.uid).problems).toEqual([
      expect.stringMatching(
        /^node \/usr\/bin\/node: .* is writable by group or others$/u,
      ),
    ]);
  });
});

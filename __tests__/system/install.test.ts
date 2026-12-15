import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, type TestContext } from "vitest";

import {
  installSystem,
  renderSystem,
  SystemInstallError,
  writeRendered,
} from "../../src/system/index.js";
import { readSystemSettings } from "../../src/system/settings.js";

const SAMPLE = {
  home: "/home/agent",
  guards: { git: { stage_all: { mode: "deny" } } },
};
const SELF = { uid: process.getuid!(), gid: process.getgid!() };

function scratch(t: TestContext, raw: Record<string, unknown> = SAMPLE) {
  const base = mkdtempSync(join(tmpdir(), "pmcp-install-"));
  t.onTestFinished(() => rmSync(base, { recursive: true, force: true }));
  const source = join(base, "render");
  const root = join(base, "root");
  mkdirSync(root);
  writeRendered(source, renderSystem(readSystemSettings(raw)));
  const install = (more: { dryRun?: boolean; uid?: number } = {}) =>
    installSystem({
      source,
      root,
      uid: more.uid ?? 0,
      owner: SELF,
      dryRun: more.dryRun ?? false,
    });
  return { base, source, root, install };
}

function mode(path: string): string {
  return (statSync(path).mode & 0o777).toString(8);
}

describe("pmcp system install", () => {
  it("refuses to run as anyone but root", (t) => {
    const { root, install } = scratch(t);
    expect(() => install({ uid: 1000 })).toThrow(SystemInstallError);
    expect(() => install({ uid: 1000 })).toThrow("run it as root");
    expect(existsSync(join(root, "etc"))).toBe(false);
  });

  it("writes 0644 files and 0755 directories with a manifest", (t) => {
    const { root, install } = scratch(t);
    const result = install();
    expect(result.written).toEqual([
      "/etc/pmcp/policy.json",
      "/etc/pmcp/hook.mjs",
      "/etc/claude-code/managed-settings.d/50-pmcp.json",
      "/etc/codex/requirements.toml",
    ]);
    for (const file of [...result.written, "/etc/pmcp/manifest.json"]) {
      expect(mode(join(root, file)), file).toBe("644");
      expect(statSync(join(root, file)).uid).toBe(SELF.uid);
    }
    for (const dir of [
      "/etc/pmcp",
      "/etc/claude-code",
      "/etc/claude-code/managed-settings.d",
      "/etc/codex",
    ])
      expect(mode(join(root, dir)), dir).toBe("755");
    const manifest = JSON.parse(
      readFileSync(join(root, "etc/pmcp/manifest.json"), "utf8"),
    );
    expect(Object.keys(manifest.files).sort()).toEqual(
      [...result.written].sort(),
    );
  });

  it("shows a diff and writes nothing on a dry run", (t) => {
    const { root, install } = scratch(t);
    const result = install({ dryRun: true });
    expect(result.diff.join("\n")).toContain(
      "+++ /etc/claude-code/managed-settings.d/50-pmcp.json",
    );
    expect(result.diff.join("\n")).toMatch(
      /~ \/etc\/pmcp\/hook\.mjs sha256 absent -> /u,
    );
    expect(existsSync(join(root, "etc"))).toBe(false);
  });

  it("changes nothing on a second install of the same render", (t) => {
    const { install } = scratch(t);
    install();
    const again = install();
    expect(again.written).toEqual([]);
    expect(again.diff).toEqual([]);
  });

  it("refuses to overwrite a file it did not write, and writes nothing", (t) => {
    const { root, install } = scratch(t);
    mkdirSync(join(root, "etc/codex"), { recursive: true });
    writeFileSync(join(root, "etc/codex/requirements.toml"), "[rules]\n");
    expect(() => install()).toThrow(
      "/etc/codex/requirements.toml was not written by pmcp system install",
    );
    expect(existsSync(join(root, "etc/pmcp/policy.json"))).toBe(false);
  });

  it("refuses a file pmcp wrote that was changed since", (t) => {
    const { root, install } = scratch(t);
    install();
    writeFileSync(join(root, "etc/pmcp/policy.json"), "{}\n");
    expect(() => install()).toThrow("was not written by pmcp system install");
  });

  it("refuses a symlink where a file belongs", (t) => {
    const { base, root, install } = scratch(t);
    mkdirSync(join(root, "etc/pmcp"), { recursive: true });
    writeFileSync(join(base, "elsewhere.json"), "{}");
    symlinkSync(
      join(base, "elsewhere.json"),
      join(root, "etc/pmcp/policy.json"),
    );
    expect(() => install()).toThrow("is not a regular file");
  });

  it("removes a file it wrote for a target no longer rendered", (t) => {
    const { root, source, install } = scratch(t);
    install();
    writeRendered(
      source,
      renderSystem(readSystemSettings({ ...SAMPLE, targets: ["claude"] })),
    );
    const result = install();
    expect(result.removed).toEqual(["/etc/codex/requirements.toml"]);
    expect(existsSync(join(root, "etc/codex/requirements.toml"))).toBe(false);
  });

  it("refuses a directory that is not a render", (t) => {
    const { base, root } = scratch(t);
    expect(() =>
      installSystem({
        source: join(base, "nothing"),
        root,
        uid: 0,
        owner: SELF,
        dryRun: false,
      }),
    ).toThrow("is not a pmcp system render");
  });
});

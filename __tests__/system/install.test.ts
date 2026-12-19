import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { describe, expect, it, type TestContext } from "vitest";

import {
  installSystem,
  planInstall,
  renderSystem,
  sha256,
  SystemInstallError,
  writeRendered,
} from "../../src/system/index.js";
import { manifestText } from "../../src/system/manifest.js";
import { readSystemSettings } from "../../src/system/settings.js";
import { scratchHost, SELF } from "./scratch-host.js";

const SAMPLE = {
  home: "/home/agent",
  guards: { git: { stage_all: { mode: "deny" } } },
};

function scratch(t: TestContext, raw: Record<string, unknown> = SAMPLE) {
  return scratchHost(t, raw);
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
    expect(existsSync(join(root, "etc/pmcp/manifest.next.json"))).toBe(false);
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

  it("names the digest of the manifest it would write", (t) => {
    const { source, digest } = scratch(t);
    const files = renderSystem(readSystemSettings(SAMPLE));
    const shas = Object.fromEntries(
      files.map((file) => [file.path, sha256(file.content)]),
    );
    expect(digest()).toBe(sha256(manifestText(shas)));
    expect(existsSync(source)).toBe(true);
  });

  it("refuses without --expect, and writes nothing", (t) => {
    const { root, options } = scratch(t);
    expect(() => installSystem(options())).toThrow(
      /pass --expect [0-9a-f]{64}/u,
    );
    expect(existsSync(join(root, "etc"))).toBe(false);
  });

  it("refuses a render whose digest differs, but still plans the diff", (t) => {
    const { root, options, install } = scratch(t);
    const plan = planInstall(options({ expect: "0".repeat(64) }));
    expect(plan.diff.length).toBeGreaterThan(0);
    expect(plan.refused).toEqual([
      expect.stringMatching(
        /^the render's digest is [0-9a-f]{64}, not the expected 0+$/u,
      ),
    ]);
    expect(() => install({ expect: "0".repeat(64) })).toThrow(
      "nothing was written",
    );
    expect(existsSync(join(root, "etc"))).toBe(false);
  });

  it("refuses a node the agents' user could replace", (t) => {
    const { root, install } = scratch(t);
    chmodSync(join(root, "usr/bin"), 0o777);
    expect(() => install()).toThrow(
      /node \/usr\/bin\/node: .*\/usr\/bin is writable by group or others/u,
    );
    expect(existsSync(join(root, "etc"))).toBe(false);
  });

  it("refuses a node owned by someone else", (t) => {
    const { options } = scratch(t);
    const plan = planInstall(
      options({ owner: { uid: SELF.uid + 1, gid: SELF.gid } }),
    );
    expect(plan.refused.join("\n")).toMatch(/is owned by uid \d+/u);
  });

  it("refuses a missing node", (t) => {
    const { root, install } = scratch(t, {
      ...SAMPLE,
      node: "/opt/node/bin/node",
    });
    expect(() => install()).toThrow("node /opt/node/bin/node does not exist");
    expect(existsSync(join(root, "etc"))).toBe(false);
  });

  it("changes nothing on a second install of the same render", (t) => {
    const { install } = scratch(t);
    install();
    const again = install();
    expect(again.written).toEqual([]);
    expect(again.diff).toEqual([]);
  });

  it("finishes an install that stopped between its renames", (t) => {
    const { root, render, install } = scratch(t);
    install();
    render({ ...SAMPLE, targets: ["claude"] });
    const second = renderSystem(
      readSystemSettings({ ...SAMPLE, targets: ["claude"] }),
    );
    const pending = Object.fromEntries(
      second.map((file) => [file.path, sha256(file.content)]),
    );
    const policy = second.find(
      (file) => file.path === "/etc/pmcp/policy.json",
    )!;
    writeFileSync(
      join(root, "etc/pmcp/manifest.next.json"),
      manifestText(pending),
    );
    writeFileSync(join(root, "etc/pmcp/policy.json"), policy.content);
    writeFileSync(join(root, "etc/pmcp/hook.mjs.pmcp-1.tmp"), "half");
    render({ ...SAMPLE, guards: {} });
    const result = install();
    expect(result.diff[0]).toContain("an earlier install stopped part way");
    expect(result.written).toContain("/etc/pmcp/policy.json");
    expect(existsSync(join(root, "etc/pmcp/manifest.next.json"))).toBe(false);
    expect(readdirSync(join(root, "etc/pmcp")).sort()).toEqual([
      "hook.mjs",
      "manifest.json",
      "policy.json",
    ]);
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

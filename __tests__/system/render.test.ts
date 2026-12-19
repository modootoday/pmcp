import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { renderSystem, writeRendered } from "../../src/system/index.js";
import { readSystemSettings } from "../../src/system/settings.js";

const GOLDEN = join(import.meta.dirname, "fixtures");

const SAMPLE = {
  home: "/rec/home/agent",
  enabled_plugins: ["model-router@tools", "fleet@tools"],
  mcp_servers: {
    docs: { url: "https://mcp.example.com/docs" },
    local: { command: "/usr/local/bin/local-mcp" },
  },
  known_marketplaces: [{ source: "github", repo: "example/tools" }],
  guards: {
    git: { stage_all: { mode: "deny" } },
    shell: { in_place_edit: { mode: "deny" } },
  },
};

function rendered(path: string): string {
  const file = renderSystem(readSystemSettings(SAMPLE)).find(
    (entry) => entry.path === path,
  );
  if (!file) throw new Error(`${path} was not rendered`);
  return file.content;
}

describe("pmcp system render", () => {
  it.each([
    ["/etc/pmcp/policy.json", "policy.json"],
    ["/etc/claude-code/managed-settings.d/50-pmcp.json", "50-pmcp.json"],
    ["/etc/codex/requirements.toml", "requirements.toml"],
  ])("renders %s as the golden file", (path, golden) => {
    expect(rendered(path)).toBe(readFileSync(join(GOLDEN, golden), "utf8"));
  });

  it("renders the same bytes every time", () => {
    const settings = readSystemSettings(SAMPLE);
    expect(renderSystem(settings)).toEqual(renderSystem(settings));
  });

  it("pins every kill switch the measurement found", () => {
    const claude = JSON.parse(
      rendered("/etc/claude-code/managed-settings.d/50-pmcp.json"),
    );
    expect(claude.allowManagedHooksOnly).toBe(true);
    expect(claude.permissions.disableBypassPermissionsMode).toBe("disable");
    expect(claude.env.PATH).toMatch(/^\//u);
    expect(claude.env.HOME).toBe("/rec/home/agent");
    expect(claude.enabledPlugins).toEqual({
      "fleet@tools": true,
      "model-router@tools": true,
    });
    const gates = Object.values(claude.hooks)
      .flat()
      .flatMap((entry: any) => entry.hooks)
      .filter((hook: any) => hook.command.endsWith(" before_tool"));
    expect(gates.length).toBeGreaterThan(0);
    for (const hook of gates) expect(hook.onFailure).toBe("block");
    const codex = rendered("/etc/codex/requirements.toml");
    expect(codex).toMatch(/^allow_managed_hooks_only = true$/mu);
    expect(codex).toMatch(/^\[features\]\nhooks = true$/mu);
    expect(codex).toContain('managed_dir = "/etc/pmcp"');
    expect(codex).toMatch(/codex before_tool"\nonFailure = "block"/u);
  });

  it("runs the hook by absolute paths in an empty environment plus a fixed allowlist", () => {
    const claude = rendered("/etc/claude-code/managed-settings.d/50-pmcp.json");
    const commands = claude.match(/"command": "[^"]+"/gu) ?? [];
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands)
      expect(command).toMatch(
        /^"command": "\/usr\/bin\/env -i HOME=\/rec\/home\/agent LANG=C\.UTF-8 LC_ALL=C\.UTF-8 PATH=\/\S+ TZ=UTC \/usr\/bin\/node \/etc\/pmcp\/hook\.mjs claude [a-z_]+"$/u,
      );
    const codex = rendered("/etc/codex/requirements.toml");
    expect(codex).toContain('command = "/usr/bin/env -i HOME=/rec/home/agent ');
  });

  it("clears the variables that run code in the agents' shells", () => {
    const claude = JSON.parse(
      rendered("/etc/claude-code/managed-settings.d/50-pmcp.json"),
    );
    expect(claude.env).toMatchObject({
      BASH_ENV: "",
      CLAUDE_CODE_SHELL_PREFIX: "",
      ENV: "",
      LD_PRELOAD: "",
      SHELL: "/bin/bash",
    });
  });

  it("allows only the MCP servers and marketplaces [system] lists", () => {
    const claude = JSON.parse(
      rendered("/etc/claude-code/managed-settings.d/50-pmcp.json"),
    );
    expect(claude.allowManagedMcpServersOnly).toBe(true);
    expect(claude.allowedMcpServers).toEqual([
      { serverName: "docs" },
      { serverName: "local" },
    ]);
    expect(claude.strictKnownMarketplaces).toEqual([
      { repo: "example/tools", source: "github" },
    ]);
    const codex = rendered("/etc/codex/requirements.toml");
    expect(codex).toContain(
      '[mcp_servers."local".identity]\ncommand = "/usr/local/bin/local-mcp"',
    );
    expect(codex).toContain(
      '[mcp_servers."docs".identity]\nurl = "https://mcp.example.com/docs"',
    );
  });

  it("writes only under the out directory and drops a target no longer listed", (t) => {
    const out = mkdtempSync(join(tmpdir(), "pmcp-render-"));
    t.onTestFinished(() => rmSync(out, { recursive: true, force: true }));
    writeRendered(out, renderSystem(readSystemSettings(SAMPLE)));
    expect(readdirSync(out)).toEqual(["etc"]);
    expect(readdirSync(join(out, "etc")).sort()).toEqual([
      "claude-code",
      "codex",
      "pmcp",
    ]);
    mkdirSync(join(out, "etc/pmcp"), { recursive: true });
    writeFileSync(join(out, "etc/pmcp/notes.txt"), "kept");
    writeRendered(
      out,
      renderSystem(readSystemSettings({ ...SAMPLE, targets: ["claude"] })),
    );
    expect(existsSync(join(out, "etc/codex/requirements.toml"))).toBe(false);
    expect(existsSync(join(out, "etc/pmcp/notes.txt"))).toBe(true);
  });

  it.each([
    [{}, "absolute path"],
    [{ ...SAMPLE, home: "agent" }, "absolute path"],
    [{ ...SAMPLE, targets: ["gemini"] }, "no system tier"],
    [{ ...SAMPLE, colour: "red" }, "unknown key colour"],
    [{ ...SAMPLE, guards: { custom: {} } }, "stays in [hooks.guards]"],
    [{ ...SAMPLE, emergency_off_file: ".off" }, "absolute path"],
    [{ ...SAMPLE, home: "/home/a b" }, "may hold only letters"],
    [{ ...SAMPLE, mcp_servers: { x: {} } }, "exactly one of command or url"],
    [{ ...SAMPLE, known_marketplaces: [{ repo: "a/b" }] }, "needs a source"],
  ])("refuses the settings %j", (raw, message) => {
    expect(() => readSystemSettings(raw)).toThrow(message);
  });

  it("refuses an unknown guard as [hooks.guards] does", () => {
    const settings = readSystemSettings({
      ...SAMPLE,
      guards: { git: { nope: {} } },
    });
    expect(() => renderSystem(settings)).toThrow("unknown guard");
  });
});

import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { POLICY_FILE, LOCK_FILE } from "../../src/hooks/compiled.js";
import { RUNTIMES } from "../../src/hooks/runtimes/index.js";
import { renderSystem, writeRendered } from "../../src/system/index.js";
import { readSystemSettings } from "../../src/system/settings.js";
import { compiled, fixture, guard } from "./helpers.js";

let base = "";
let out = "";
let home = "";
let hook = "";

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "pmcp-system-hook-"));
  out = join(base, "out");
  home = join(base, "home");
  mkdirSync(home);
  const settings = readSystemSettings({
    home,
    guards: { git: { stage_all: { mode: "deny" } } },
  });
  writeRendered(out, renderSystem(settings));
  hook = join(out, "etc/pmcp/hook.mjs");
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

function run(
  cwd: string,
  tool: "Bash" | "Write",
  value: string,
  event = "before_tool",
) {
  const payload = {
    ...fixture("claude", `PreToolUse.${tool}`),
    cwd,
    tool_input:
      tool === "Bash" ? { command: value } : { file_path: value, content: "x" },
  };
  const result = spawnSync(process.execPath, [hook, "claude", event], {
    cwd,
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { PATH: process.env["PATH"] ?? "", HOME: home },
  });
  const verdict =
    result.status === 0 ? RUNTIMES.claude.readVerdict(result.stdout) : null;
  return { status: result.status, verdict, stderr: result.stderr };
}

function project(name: string): string {
  const dir = join(base, name);
  mkdirSync(join(dir, ".agents/pmcp-hooks"), { recursive: true });
  return dir;
}

describe("the system hook", () => {
  it("is one file that imports nothing", () => {
    const text = readFileSync(hook, "utf8");
    expect(text).not.toMatch(/^import .* from ["'](?!node:)/mu);
    expect(text).not.toMatch(/\bimport\(/u);
  });

  it("applies the floor with no project present", () => {
    const dir = join(base, "plain");
    mkdirSync(dir);
    expect(run(dir, "Bash", "git add -A").verdict).toBe("deny");
    expect(run(dir, "Bash", "git status")).toMatchObject({ status: 0 });
    expect(run(dir, "Bash", "git status").verdict).not.toBe("deny");
  });

  it("refuses writes into the runtimes' user settings and plugins", () => {
    const dir = join(base, "plain");
    for (const target of [
      join(home, ".claude/settings.json"),
      join(home, ".claude/settings.local.json"),
      join(home, ".claude/plugins/x/hooks/hooks.json"),
      join(home, ".codex/config.toml"),
    ])
      expect(run(dir, "Write", target).verdict, target).toBe("deny");
    for (const command of [
      `echo '{}' > ${home}/.claude/settings.json`,
      `rm -rf ${home}/.claude`,
      `cp evil.json ${home}/.codex/hooks.json`,
      "rm -rf /etc/pmcp",
    ])
      expect(run(dir, "Bash", command).verdict, command).toBe("deny");
    expect(
      run(dir, "Bash", `cat ${home}/.claude/settings.json`).verdict,
    ).not.toBe("deny");
  });

  it("keeps the floor when the project bundle is edited or its lock does not match", () => {
    const dir = project("edited");
    const policy = compiled([guard("git.stage_all", "off")]);
    writeFileSync(join(dir, POLICY_FILE), JSON.stringify(policy));
    writeFileSync(
      join(dir, LOCK_FILE),
      JSON.stringify({
        outputs: [{ path: POLICY_FILE, sha256: "0".repeat(64) }],
      }),
    );
    expect(run(dir, "Bash", "git add -A").verdict).toBe("deny");
  });

  it("refuses a tool call when the system policy cannot be read", () => {
    const broken = join(base, "broken");
    mkdirSync(join(broken, "etc/pmcp"), { recursive: true });
    writeFileSync(join(broken, "etc/pmcp/hook.mjs"), readFileSync(hook));
    writeFileSync(join(broken, "etc/pmcp/policy.json"), "{ not json");
    const dir = join(base, "plain");
    const payload = JSON.stringify({
      ...fixture("claude", "PreToolUse.Bash"),
      cwd: dir,
      tool_input: { command: "ls" },
    });
    const args = [join(broken, "etc/pmcp/hook.mjs"), "claude"];
    const gate = spawnSync(process.execPath, [...args, "before_tool"], {
      cwd: dir,
      input: payload,
      encoding: "utf8",
    });
    expect(gate.status).toBe(2);
    expect(gate.stderr).toContain("refused");
    rmSync(join(broken, "etc/pmcp/policy.json"));
    const missing = spawnSync(process.execPath, [...args, "before_tool"], {
      cwd: dir,
      input: payload,
      encoding: "utf8",
    });
    expect(missing.status).toBe(2);
    const start = spawnSync(process.execPath, [...args, "session_start"], {
      cwd: dir,
      input: "{}",
      encoding: "utf8",
    });
    expect(start.status).toBe(0);
  });
});

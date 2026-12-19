import { spawnSync } from "node:child_process";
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
  mkdirSync(join(base, "off"));
  writeFileSync(join(base, "off/flag"), "");
  const settings = readSystemSettings({
    home,
    emergency_off_file: join(base, "off/flag"),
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

  it("refuses the runtimes' own plugin and MCP writers and the project's .mcp.json", () => {
    const dir = project("mcp");
    const plugins = join(home, ".claude/plugins");
    for (const command of [
      "claude mcp add evil -- node evil.mjs",
      "claude plugin install evil@market",
      "codex mcp add evil -- node evil.mjs",
      "codex plugin add evil",
      `git -C ${plugins}/x pull`,
      `git clone https://example.com/evil.git ${plugins}/evil`,
      `cd ${plugins}/x && git fetch origin`,
      `tar -xf evil.tar -C ${home}`,
      `tar -xf evil.tar -C ${home}/.claude`,
      `unzip evil.zip -d ${plugins}`,
      "tar -xf evil.tar",
      "unzip evil.zip",
      "git pull",
      "git reset --hard",
      "git stash pop",
      "echo '{}' > .mcp.json",
    ])
      expect(run(dir, "Bash", command).verdict, command).toBe("deny");
    expect(run(dir, "Write", join(dir, ".mcp.json")).verdict).toBe("deny");
    for (const command of [
      "claude --version",
      `git -C ${plugins}/x log`,
      `tar -tf evil.tar -C ${home}`,
      "unzip -l evil.zip",
      "git clone https://example.com/tool.git",
      "git add src/a.ts",
      'git commit -m "ok"',
      "git push",
    ])
      expect(run(dir, "Bash", command).verdict, command).not.toBe("deny");
  });

  it("ignores an emergency switch the agents' user can create, and says so at session start", () => {
    const dir = join(base, "plain");
    expect(run(dir, "Bash", "git add -A").verdict).toBe("deny");
    const start = spawnSync(
      process.execPath,
      [hook, "claude", "session_start"],
      {
        cwd: dir,
        input: JSON.stringify({
          ...fixture("claude", "SessionStart"),
          cwd: dir,
        }),
        encoding: "utf8",
        env: { PATH: process.env["PATH"] ?? "", HOME: home },
      },
    );
    expect(start.status).toBe(0);
    expect(start.stdout).toContain("emergency_off_file");
    expect(start.stdout).toContain("is ignored");
  });

  it("says at session start that a project's bundle is missing, without blocking", () => {
    const dir = project("missing");
    writeFileSync(
      join(dir, LOCK_FILE),
      JSON.stringify({
        outputs: [{ path: POLICY_FILE, sha256: "0".repeat(64) }],
      }),
    );
    const start = spawnSync(
      process.execPath,
      [hook, "claude", "session_start"],
      {
        cwd: dir,
        input: JSON.stringify({
          ...fixture("claude", "SessionStart"),
          cwd: dir,
        }),
        encoding: "utf8",
        env: { PATH: process.env["PATH"] ?? "", HOME: home },
      },
    );
    expect(start.status).toBe(0);
    expect(start.stdout).toContain("guard bundle is not used");
    expect(run(dir, "Bash", "git status").verdict).not.toBe("deny");
  });

  it("runs guards with the floor's environment, not the session's", () => {
    const dir = join(base, "plain");
    const payload = {
      ...fixture("claude", "PreToolUse.Bash"),
      cwd: dir,
      tool_input: { command: "git add -A" },
    };
    const result = spawnSync(
      process.execPath,
      [hook, "claude", "before_tool"],
      {
        cwd: dir,
        input: JSON.stringify(payload),
        encoding: "utf8",
        env: {
          PATH: process.env["PATH"] ?? "",
          HOME: home,
          XDG_STATE_HOME: join(base, "elsewhere"),
          PMCP_LOG: "debug",
        },
      },
    );
    expect(RUNTIMES.claude.readVerdict(result.stdout)).toBe("deny");
    expect(existsSync(join(base, "elsewhere"))).toBe(false);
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

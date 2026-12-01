import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  INSTALLABLE_HARNESSES,
  detectInstalledHarnesses,
  installRuntimePlugins,
  parseHarnessesOption,
  runtimePluginInstalled,
} from "../../src/host/install-plugins.js";
import { publicMarketplaceRoot } from "../../src/marketplace/builtin.js";
import { pluginExportFiles } from "../../src/marketplace/export.js";
import { runtimePluginsDoctor } from "../../src/project/host.js";
import { validateMarketplace } from "../../scripts/validate-marketplace.mjs";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function tempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "pmcp-install-plugins-"));
  dirs.push(dir);
  return dir;
}

describe("SSOT cross-agent marketplace & pmcp-runtime plugin", () => {
  it("validates all 6 provider schemas in the generated marketplace", () => {
    const report = validateMarketplace(publicMarketplaceRoot());
    expect(report.ok).toBe(true);
    expect(report.runtimePlugins).toContain("pmcp-runtime");
    expect(report.harnesses).toEqual([
      "claude",
      "codex",
      "gemini",
      "agy",
      "grok",
      "opencode",
    ]);
  });

  it("exports pmcp-runtime hooks and scripts per native runtime", () => {
    const root = publicMarketplaceRoot();
    expect(
      pluginExportFiles(root, "pmcp-runtime", "claude").has(
        ".claude-plugin/hooks.json",
      ),
    ).toBe(true);
    expect(
      pluginExportFiles(root, "pmcp-runtime", "codex").has(
        ".codex-plugin/hooks.json",
      ),
    ).toBe(true);
    expect(
      pluginExportFiles(root, "pmcp-runtime", "gemini").has("hooks/hooks.json"),
    ).toBe(true);
    expect(
      pluginExportFiles(root, "pmcp-runtime", "grok").has(
        ".grok-plugin/hooks.json",
      ),
    ).toBe(true);
    expect(
      pluginExportFiles(root, "pmcp-runtime", "agy").has("hooks.json"),
    ).toBe(true);
  });

  it("dry-runs without writing files, installs all 6 harnesses idempotently, and satisfies doctor", () => {
    const home = tempHome();
    const dry = installRuntimePlugins({
      home,
      harnesses: INSTALLABLE_HARNESSES,
      dryRun: true,
    });
    expect(dry.dryRun).toBe(true);
    expect(dry.results.map((r) => [r.harness, r.status])).toEqual(
      INSTALLABLE_HARNESSES.map((h) => [h, "created"]),
    );
    expect(existsSync(join(home, ".claude/plugins/pmcp-runtime"))).toBe(false);
    expect(
      existsSync(join(home, ".config/opencode/plugins/pmcp-runtime.js")),
    ).toBe(false);

    const beforeDoc = runtimePluginsDoctor(
      home,
      new Set(["claude", "codex", "antigravity"]),
    );
    expect(beforeDoc).toMatchObject({
      status: "warn",
      check: "pmcp-runtime telemetry plugins",
    });

    const applied = installRuntimePlugins({
      home,
      harnesses: INSTALLABLE_HARNESSES,
      dryRun: false,
    });
    expect(applied.results.every((r) => r.status === "created")).toBe(true);

    // Antigravity hooks.json lives at plugin root with named-hook map.
    const agyHooks = JSON.parse(
      readFileSync(
        join(home, ".gemini/config/plugins/pmcp-runtime/hooks.json"),
        "utf8",
      ),
    );
    expect(agyHooks["pmcp-runtime"].SessionStart[0].command).toBe(
      "pmcp-pty emit --harness agy --event SessionStart || echo '{}'",
    );
    expect(agyHooks["pmcp-runtime"].PreToolUse[0].matcher).toBe(".*");
    expect(agyHooks["pmcp-runtime"].PreToolUse[0].hooks[0].command).toBe(
      `pmcp-pty emit --harness agy --event PreToolUse || echo '{"decision":"allow"}'`,
    );

    // OpenCode single-file plugin installed cleanly.
    const ocSrc = readFileSync(
      join(home, ".config/opencode/plugins/pmcp-runtime.js"),
      "utf8",
    );
    expect(ocSrc).toContain("PmcpRuntimePlugin");

    for (const h of INSTALLABLE_HARNESSES) {
      expect(runtimePluginInstalled(home, h)).toBe(true);
    }
    expect(runtimePluginInstalled(home, "antigravity")).toBe(true);

    // Re-running is a clean no-op.
    const again = installRuntimePlugins({
      home,
      harnesses: INSTALLABLE_HARNESSES,
      dryRun: false,
    });
    expect(again.results.every((r) => r.status === "unchanged")).toBe(true);

    const afterDoc = runtimePluginsDoctor(
      home,
      new Set(["claude", "codex", "antigravity", "gemini", "grok", "opencode"]),
    );
    expect(afterDoc).toMatchObject({
      status: "ok",
      check: "pmcp-runtime telemetry plugins",
    });
  });

  it("auto-detects installed harnesses and normalizes antigravity alias", () => {
    const home = tempHome();
    mkdirSync(join(home, ".claude"), { recursive: true });
    mkdirSync(join(home, ".gemini", "config"), { recursive: true });
    expect(detectInstalledHarnesses(home)).toEqual(["claude", "agy"]);
    expect(parseHarnessesOption("claude,antigravity,grok", home)).toEqual([
      "claude",
      "agy",
      "grok",
    ]);
    expect(parseHarnessesOption("all", home)).toEqual([
      ...INSTALLABLE_HARNESSES,
    ]);
  });
});

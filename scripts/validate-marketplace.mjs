import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  readMarketplaceSsot,
  readRuntimePluginSsots,
} from "./marketplace/runtime-plugin.mjs";

export function validateMarketplace(root) {
  const mp = readMarketplaceSsot(root);
  const runtimePlugins = readRuntimePluginSsots(root);
  const claudeMarket = JSON.parse(
    readFileSync(join(root, ".claude-plugin/marketplace.json"), "utf8"),
  );
  const codexMarket = JSON.parse(
    readFileSync(join(root, ".agents/plugins/marketplace.json"), "utf8"),
  );
  const grokIndex = JSON.parse(
    readFileSync(join(root, "plugin-index.json"), "utf8"),
  );

  assert.equal(claudeMarket.name, mp.name, "Claude marketplace name mismatch");
  assert.equal(codexMarket.name, mp.name, "Codex marketplace name mismatch");
  assert.equal(grokIndex.marketplace, mp.name, "Grok plugin-index mismatch");

  for (const { ssot } of runtimePlugins) {
    const dir = join(root, "plugins", ssot.id);
    assert.ok(
      claudeMarket.plugins.some((p) => p.name === ssot.id),
      `Missing ${ssot.id} in .claude-plugin/marketplace.json`,
    );
    assert.ok(
      codexMarket.plugins.some((p) => p.name === ssot.id),
      `Missing ${ssot.id} in .agents/plugins/marketplace.json`,
    );
    assert.ok(
      grokIndex.plugins.some((p) => p.name === ssot.id),
      `Missing ${ssot.id} in plugin-index.json`,
    );

    // 1. Antigravity: root hooks.json with named hook set, flat lifecycle arrays + grouped tool matchers.
    const agyHooks = JSON.parse(
      readFileSync(join(dir, ssot.harnesses.agy.hooksPath), "utf8"),
    );
    const agySet = agyHooks[ssot.harnesses.agy.hookSetName];
    assert.ok(
      agySet,
      `Antigravity root hooks.json missing ${ssot.harnesses.agy.hookSetName}`,
    );
    for (const ev of ssot.harnesses.agy.flatEvents) {
      assert.ok(
        Array.isArray(agySet[ev]) && agySet[ev][0]?.type === "command",
        `AGY flat event ${ev} invalid`,
      );
    }
    for (const item of ssot.harnesses.agy.groupedEvents) {
      assert.ok(
        Array.isArray(agySet[item.event]) &&
          typeof agySet[item.event][0]?.matcher === "string" &&
          Array.isArray(agySet[item.event][0]?.hooks),
        `AGY grouped event ${item.event} invalid`,
      );
    }

    // 2. Claude, Codex, Gemini, Grok grouped hooks contracts.
    for (const id of ["claude", "codex", "gemini", "grok"]) {
      const cfg = ssot.harnesses[id];
      const manifest = JSON.parse(
        readFileSync(join(dir, cfg.manifestPath), "utf8"),
      );
      assert.equal(manifest.name, ssot.id, `${id} manifest name mismatch`);
      const hookDoc = JSON.parse(
        readFileSync(join(dir, cfg.hooksPath), "utf8"),
      );
      assert.ok(
        hookDoc.hooks && typeof hookDoc.hooks === "object",
        `${id} hooks missing`,
      );
      for (const item of cfg.events) {
        const list = hookDoc.hooks[item.event];
        assert.ok(
          Array.isArray(list) &&
            list.length > 0 &&
            list[0].hooks?.[0]?.command?.includes(`--harness ${id}`),
          `${id} missing hook for ${item.event}`,
        );
      }
    }

    // 3. OpenCode plugin & fallback bridge exist and are non-empty.
    const ocPath = join(dir, ssot.harnesses.opencode.pluginPath);
    assert.ok(existsSync(ocPath), `Missing OpenCode plugin ${ocPath}`);
    const ocSrc = readFileSync(ocPath, "utf8");
    assert.ok(
      ocSrc.includes("PMCP_PTY_SOCKET"),
      "OpenCode plugin missing PMCP_PTY_SOCKET",
    );
    assert.ok(
      ocSrc.includes("session.idle"),
      "OpenCode plugin missing session.idle",
    );

    const skillPath = join(dir, "skills", ssot.skill.name, "SKILL.md");
    assert.ok(existsSync(skillPath), `Missing skill ${skillPath}`);
    const bridgePath = join(dir, "scripts", "pmcp-hook-bridge.mjs");
    assert.ok(existsSync(bridgePath), `Missing bridge ${bridgePath}`);
  }

  return {
    ok: true,
    runtimePlugins: runtimePlugins.map((p) => p.ssot.id),
    harnesses: mp.harnesses,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  console.log(JSON.stringify(validateMarketplace(root)));
}

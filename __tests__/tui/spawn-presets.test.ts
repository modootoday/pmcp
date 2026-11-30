import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it, type TestContext } from "vitest";

import {
  dropSpawnArguments,
  spawnArguments,
  spawnPresets,
} from "../../src/tui/startup/spawn-presets.js";

const tui = {
  runtime: "auto",
  presets: {
    reviewer: {
      runtime: "claude-code",
      isolation: "scratch",
      role: "verifier",
      group: "billing",
      model: "fast",
      desk_memory_mb: 4096,
      workers: [{ runtime: "codex" }],
    },
    odd: { runtime: "unknown", isolation: "container", role: 7 },
    broken: "not a table",
  },
};

describe("spawn presets handed to pmcp-tui", () => {
  it("takes the form's keys from each preset table, in the form's runtime names", () => {
    expect(spawnPresets(tui)).toEqual([
      {
        name: "reviewer",
        runtime: "claude",
        isolation: "scratch",
        model: "fast",
        role: "verifier",
        group: "billing",
        memoryMb: 4096,
      },
      { name: "odd" },
    ]);
  });

  it("gives none without a presets table", () => {
    expect(spawnPresets(undefined)).toEqual([]);
    expect(spawnPresets({ runtime: "auto" })).toEqual([]);
    expect(spawnPresets({ presets: [] })).toEqual([]);
  });

  it("names the project root always and a presets file only when there are presets", (t: TestContext) => {
    expect(spawnArguments("/repo", undefined)).toEqual([
      "--project-root",
      "/repo",
    ]);
    const args = spawnArguments("/repo", tui);
    const file = args[3]!;
    t.onTestFinished(() =>
      rmSync(dirname(file), { recursive: true, force: true }),
    );
    expect(args.slice(0, 3)).toEqual([
      "--project-root",
      "/repo",
      "--spawn-presets",
    ]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(spawnPresets(tui));
    dropSpawnArguments(args);
    expect(existsSync(dirname(file))).toBe(false);
    dropSpawnArguments(["--project-root", "/repo"]);
  });
});

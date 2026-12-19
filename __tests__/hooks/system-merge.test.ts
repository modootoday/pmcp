import { describe, expect, it } from "vitest";

import { mergePolicies } from "../../src/hooks/system-entry/merge.js";
import { compiled, guard } from "./helpers.js";

const SYSTEM = {
  protect: {
    files: ["/h/.claude/settings.json"],
    trees: [],
    projectFiles: [".mcp.json"],
  },
  env: { HOME: "/h", PATH: "/usr/bin:/bin" },
  node: "/usr/bin/node",
};

function floor() {
  return compiled(
    [
      guard("git.stage_all", "deny"),
      guard("shell.in_place_edit", "warn", { allow: ["a"] }),
    ],
    {
      emergencyOffFile: "/etc/pmcp/off",
      lowering: { codex: { ask: "deny" } },
      system: SYSTEM,
    },
  );
}

function modes(policy: ReturnType<typeof floor>) {
  return Object.fromEntries(
    policy.guards.map((entry) => [entry.id, entry.mode]),
  );
}

describe("the system floor merged with a project policy", () => {
  it("is the floor alone when there is no verified project policy", () => {
    expect(mergePolicies(floor(), null)).toEqual(floor());
  });

  it("lets the strictest mode win for each guard", () => {
    const project = compiled([
      guard("git.stage_all", "warn"),
      guard("shell.in_place_edit", "deny", { allow: ["everything"] }),
    ]);
    const merged = mergePolicies(floor(), project);
    expect(modes(merged)).toEqual({
      "git.stage_all": "deny",
      "shell.in_place_edit": "deny",
    });
    const edit = merged.guards.find(
      (entry) => entry.id === "shell.in_place_edit",
    );
    expect(edit?.options).toEqual({ allow: ["a"] });
  });

  it("keeps a floor guard the project leaves out or turns off", () => {
    const merged = mergePolicies(floor(), compiled([]));
    expect(modes(merged)).toEqual({
      "git.stage_all": "deny",
      "shell.in_place_edit": "warn",
    });
  });

  it("adds the project's own guards and checks but not where state and logs live", () => {
    const project = compiled([guard("git.discard_work", "graded")], {
      stateDir: ".state",
      logFile: "/tmp/elsewhere.log",
      custom: [
        {
          name: "lint",
          command: ["node", "lint.mjs"],
          event: "before_shell",
          targets: ["claude"],
          timeoutMs: 1000,
        },
      ],
    });
    const merged = mergePolicies(floor(), project);
    expect(modes(merged)["git.discard_work"]).toBe("graded");
    expect(merged.custom).toHaveLength(1);
    expect(merged.stateDir).toBeUndefined();
    expect(merged.logFile).toBeUndefined();
  });

  it("takes targets, the emergency switch, failure handling and protected paths from the floor only", () => {
    const project = compiled([], {
      targets: ["claude"],
      emergencyOffFile: ".off",
      failure: { timeoutMs: 1, retry: 0, pass: ["read"] },
      lowering: { codex: { ask: "warn" }, gemini: { ask: "warn" } },
      system: {
        ...SYSTEM,
        protect: { files: [], trees: [], projectFiles: [] },
      },
    });
    const merged = mergePolicies(floor(), project);
    expect(merged.targets).toEqual(["claude", "codex"]);
    expect(merged.emergencyOffFile).toBe("/etc/pmcp/off");
    expect(merged.failure).toBeUndefined();
    expect(merged.system).toEqual(SYSTEM);
    expect(merged.lowering).toEqual({
      codex: { ask: "deny" },
      gemini: { ask: "warn" },
    });
  });
});

import { describe, expect, it } from "vitest";

import { compileHooks } from "../../../src/hooks/compile.js";
import { RUNTIMES } from "../../../src/hooks/runtimes/index.js";
import { compiled, decide, fixture, guard, scratchStore } from "../helpers.js";

const root = "/rec/work/probe-agy";

describe("multi-runtime graceful degradation contract", () => {
  it("lowers ask to deny on antigravity and codex while preserving ask on claude", () => {
    const out = compileHooks(
      {
        hooks: {
          targets: ["claude", "codex", "antigravity"],
          guards: {
            shell: {
              secret_exfiltration: {},
            },
          },
        },
        sessions: { registry: {} },
      },
      { root, tools: new Set(["claude", "codex", "antigravity"]) },
    );
    expect(out.policy?.lowering.antigravity).toEqual({ ask: "deny" });
    expect(out.policy?.lowering.codex).toEqual({ ask: "deny" });
    expect(out.policy?.lowering.claude).toBeUndefined();
  });

  it("omits unsupported session_end and notification bindings for antigravity", () => {
    const agy = RUNTIMES.antigravity;
    expect(agy.bindings("session_end", [], 18)).toEqual([]);
    expect(agy.bindings("notification", [], 18)).toEqual([]);
    expect(agy.capabilities.events.session_end).toBe("unsupported");
    expect(agy.capabilities.events.notification).toBe("unsupported");
    expect(agy.capabilities.outputs.ask).toBe("unsupported");
  });

  it("holds mid-turn context on antigravity until the next prompt or uncontinued stop", async () => {
    const store = scratchStore();
    store.broadcast.post({ by: "operator", text: "hold active" });
    const policy = compiled([guard("sessions.broadcast", "warn")], {
      targets: ["antigravity"],
    });
    const before = RUNTIMES.antigravity.normalize(
      "PreToolUse",
      fixture("antigravity", "PreToolUse.run_command"),
      root,
    )!;
    expect((await decide(before, policy, { store })).context).toBeUndefined();

    const prompt = RUNTIMES.antigravity.normalize(
      "PreInvocation",
      { ...fixture("antigravity", "PreInvocation.first"), initialNumSteps: 3 },
      root,
    )!;
    const delivered = await decide(prompt, policy, { store });
    expect(delivered.context?.join("\n")).toMatch(/hold active/u);
  });
});

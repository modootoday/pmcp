import { describe, expect, it } from "vitest";

import { wakeableSpawnRequest } from "../../src/harness/continuity/open-wakeable.js";

describe("wakeableSpawnRequest", () => {
  it("builds a pmcp-pty spawn request for antigravity with profile agy", () => {
    const req = wakeableSpawnRequest(
      "antigravity",
      {
        executable: "agy",
        args: ["--prompt-interactive", "Continue work"],
        cwd: "/rec/work/desk-a",
      },
      "/rec/state",
      "gemini-4-neon",
    );
    expect(req).toEqual({
      op: "spawn",
      argv: [
        "agy",
        "--model",
        "gemini-4-neon",
        "--prompt-interactive",
        "Continue work",
      ],
      cwd: "/rec/work/desk-a",
      env: { XDG_STATE_HOME: "/rec/state" },
      profile: "agy",
      delivery_setup: true,
    });
  });

  it("preserves the existing codex spawn request shape", () => {
    const req = wakeableSpawnRequest(
      "codex",
      {
        executable: "codex",
        args: ["Continue work"],
        cwd: "/rec/work/desk-a",
      },
      "/rec/state",
      undefined,
      ["/rec/state/messages"],
    );
    expect(req).toMatchObject({
      op: "spawn",
      profile: "codex",
      delivery_setup: true,
      codex_writable_roots: ["/rec/state/messages"],
    });
  });
});

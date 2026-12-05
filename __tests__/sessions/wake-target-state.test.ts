import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, type TestContext } from "vitest";

import { claudeInboundFinding } from "../../src/project/doctor/claude-inbound.js";
import type { LiveRecord } from "../../src/sessions/types.js";
import {
  userInbound,
  wakeHeld,
} from "../../src/sessions/wake/claude-inbound.js";
import { postOutcome, targetState } from "../../src/sessions/wake/claude.js";

function home(t: TestContext, settings?: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "pmcp-inbound-"));
  t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  if (settings !== undefined) {
    mkdirSync(join(dir, ".claude"), { recursive: true });
    writeFileSync(
      join(dir, ".claude/settings.json"),
      typeof settings === "string" ? settings : JSON.stringify(settings),
    );
  }
  return dir;
}

const record = (fields: Partial<LiveRecord> = {}): LiveRecord => ({
  session: "aaaaaaaa-claude-0001",
  runtime: "claude",
  live: true,
  ...fields,
});

describe("what a Claude target does with a wake", () => {
  it("reads crossSessionInbound from the user settings only", (t) => {
    expect(userInbound(home(t))).toBe("unset");
    expect(userInbound(home(t, { crossSessionInbound: "accept" }))).toBe(
      "accept",
    );
    expect(userInbound(home(t, { crossSessionInbound: "maybe" }))).toBe(
      "invalid",
    );
    expect(userInbound(home(t, "{not json"))).toBe("invalid");
  });

  it("names the target's own state instead of a fixed sentence", () => {
    expect(targetState(record(), { status: "idle" }, "unset")).toBe("idle");
    expect(targetState(record(), { status: "shell" }, "unset")).toBe("shell");
    expect(targetState(record({ status: "working" }), {}, "unset")).toBe(
      "busy",
    );
    expect(targetState(record(), {}, "unset")).toBe("unknown");
  });

  it("says held when the target bypasses permissions and the user did not accept", () => {
    const bypass = record({ permissionMode: "bypassPermissions" });
    expect(wakeHeld(bypass, "unset")).toBe(true);
    expect(wakeHeld(bypass, "accept")).toBe(false);
    expect(wakeHeld(record({ permissionMode: "default" }), "unset")).toBe(
      false,
    );
    expect(targetState(bypass, { status: "idle" }, "unset")).toMatch(
      /^held for approval/u,
    );
    expect(targetState(bypass, { status: "idle" }, "accept")).toBe("idle");
    expect(targetState(record(), { status: "idle" }, "refuse")).toMatch(
      /^refuses/u,
    );
    expect(postOutcome(bypass, "unset")).toBe("held");
    expect(postOutcome(record(), "hold")).toBe("held");
    expect(postOutcome(record(), "refuse")).toBe("refused");
    expect(postOutcome(bypass, "accept")).toBe("woken");
  });
});

describe("pmcp doctor on Claude wakes held for approval", () => {
  it("warns for a live bypassPermissions session without the user accept", (t) => {
    const live = [
      record({ alias: "lead", permissionMode: "bypassPermissions" }),
      record({ session: "bbbbbbbb-claude-0002" }),
    ];
    const finding = claudeInboundFinding(live, home(t));
    expect(finding?.status).toBe("warn");
    expect(finding?.detail).toContain("lead run in bypassPermissions");
    expect(finding?.detail).toContain("permission mode unknown for bbbbbbbb");
  });

  it("is quiet for a session in another mode, and reports a mode it does not know", (t) => {
    const quiet = claudeInboundFinding(
      [record({ permissionMode: "acceptEdits" })],
      home(t),
    );
    expect(quiet).toEqual({
      tool: "project",
      check: "Claude wakes reach sessions that bypass permissions",
      status: "ok",
    });
    const unknown = claudeInboundFinding([record({ alias: "kit" })], home(t));
    expect(unknown?.status).toBe("ok");
    expect(unknown?.detail).toBe(
      "permission mode unknown for kit (their hook has not recorded it yet)",
    );
  });

  it("warns for a hold, refuse or invalid user setting whatever the mode", (t) => {
    const live = [record({ permissionMode: "acceptEdits" })];
    const cases = [
      ["hold", 'is "hold"'],
      ["refuse", 'is "refuse"'],
      ["maybe", 'is not "accept", "hold" or "refuse"'],
    ] as const;
    for (const [value, says] of cases) {
      const finding = claudeInboundFinding(
        live,
        home(t, { crossSessionInbound: value }),
      );
      expect(finding?.status).toBe("warn");
      expect(finding?.detail).toContain(says);
    }
  });

  it("is ok once the user settings accept, and skips without Claude sessions", (t) => {
    const live = [record({ permissionMode: "bypassPermissions" })];
    const accepted = home(t, { crossSessionInbound: "accept" });
    expect(claudeInboundFinding(live, accepted)).toEqual({
      tool: "project",
      check: "Claude wakes reach sessions that bypass permissions",
      status: "ok",
    });
    expect(
      claudeInboundFinding([record({ runtime: "codex" })], home(t)),
    ).toBeNull();
  });
});

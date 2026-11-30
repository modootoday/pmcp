import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  defaultSessionName,
  swapWakeableHistory,
  wakeableSpawnRequest,
} from "../../src/harness/continuity/open-wakeable.js";

describe("wakeableSpawnRequest", () => {
  it("builds a pmcp-pty spawn request for antigravity with profile agy and optional name", () => {
    const req = wakeableSpawnRequest(
      "antigravity",
      {
        executable: "agy",
        args: ["--prompt-interactive", "Continue work"],
        cwd: "/rec/work/desk-a",
      },
      "/rec/state",
      "gemini-4-neon",
      [],
      "desk-a",
    );
    expect(req).toEqual({
      op: "spawn",
      name: "desk-a",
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

  it("builds a pmcp-pty spawn request for claude with profile claude", () => {
    const req = wakeableSpawnRequest(
      "claude",
      {
        executable: "claude",
        args: ["Continue work"],
        cwd: "/rec/work/desk-b",
      },
      "/rec/state",
      undefined,
      [],
      "desk-b",
    );
    expect(req).toEqual({
      op: "spawn",
      name: "desk-b",
      argv: ["claude", "Continue work"],
      cwd: "/rec/work/desk-b",
      env: { XDG_STATE_HOME: "/rec/state" },
      profile: "claude",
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

  it("derives sanitized session names from worktree basenames", () => {
    expect(defaultSessionName("/rec/work/desk-a")).toBe("desk-a");
    expect(defaultSessionName("/rec/work/my desk!")).toBe("my-desk");
    expect(defaultSessionName("/")).toBeUndefined();
  });
});

describe("swapWakeableHistory", () => {
  it("validates the archive before killing the previous session", async () => {
    const calls: Record<string, unknown>[] = [];
    await expect(
      swapWakeableHistory(
        "s1",
        "claude",
        "/nonexistent/archive.jsonl",
        "/tmp/pmcp.sock",
        undefined,
        {
          detach: true,
          request: async (_socket, req) => {
            calls.push(req);
            return { ok: true };
          },
        },
      ),
    ).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it("kills, removes, and respawns with the target provider and inferred desk name", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pmcp-swap-test-"));
    try {
      const archive = join(dir, "desk.jsonl");
      writeFileSync(
        archive,
        `${JSON.stringify({ version: 1, worktree: dir })}\n`,
        "utf8",
      );
      chmodSync(archive, 0o600);

      const calls: Record<string, unknown>[] = [];
      const result = await swapWakeableHistory(
        "s1",
        "claude",
        archive,
        "/tmp/pmcp.sock",
        undefined,
        {
          detach: true,
          name: "desk-alpha",
          request: async (_socket, req) => {
            calls.push(req);
            if (req["op"] === "spawn") return { ok: true, id: "s2" };
            return { ok: true };
          },
        },
      );

      expect(calls.map((c) => c["op"])).toEqual(["kill", "remove", "spawn"]);
      expect(calls[2]).toMatchObject({
        op: "spawn",
        name: "desk-alpha",
        profile: "claude",
        cwd: dir,
      });
      expect(result).toEqual({
        ok: true,
        previous: "s1",
        id: "s2",
        name: "desk-alpha",
        runtime: "claude",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("asks again for the removal while the stopped session has not exited", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pmcp-swap-race-"));
    try {
      const archive = join(dir, "desk.jsonl");
      writeFileSync(
        archive,
        `${JSON.stringify({ version: 1, worktree: dir })}\n`,
        "utf8",
      );
      chmodSync(archive, 0o600);

      let removals = 0;
      const ops: unknown[] = [];
      const result = await swapWakeableHistory(
        "s1",
        "claude",
        archive,
        "/tmp/pmcp.sock",
        undefined,
        {
          detach: true,
          name: "desk-alpha",
          removeRetryMs: 1,
          request: async (_socket, req) => {
            ops.push(req["op"]);
            if (req["op"] === "spawn") return { ok: true, id: "s2" };
            if (req["op"] !== "remove") return { ok: true };
            removals += 1;
            if (removals < 3) return { ok: false, code: "conflict" };
            return { ok: true };
          },
        },
      );

      expect(ops).toEqual(["kill", "remove", "remove", "remove", "spawn"]);
      expect(result.id).toBe("s2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("gives up and spawns nothing when the stopped session never exits", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pmcp-swap-stuck-"));
    try {
      const archive = join(dir, "desk.jsonl");
      writeFileSync(
        archive,
        `${JSON.stringify({ version: 1, worktree: dir })}\n`,
        "utf8",
      );
      chmodSync(archive, 0o600);

      const ops: unknown[] = [];
      await expect(
        swapWakeableHistory(
          "s1",
          "claude",
          archive,
          "/tmp/pmcp.sock",
          undefined,
          {
            detach: true,
            removeRetryMs: 0,
            request: async (_socket, req) => {
              ops.push(req["op"]);
              if (req["op"] === "remove")
                return { ok: false, code: "conflict" };
              return { ok: true };
            },
          },
        ),
      ).rejects.toThrow("history_swap_remove_failed: conflict");
      expect(ops).not.toContain("spawn");
      expect(ops.filter((op) => op === "remove")).toHaveLength(40);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns the auto-assigned id when an inferred desk name conflicts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pmcp-swap-conflict-"));
    try {
      const archive = join(dir, "desk.jsonl");
      writeFileSync(
        archive,
        `${JSON.stringify({ version: 1, worktree: dir })}\n`,
        "utf8",
      );
      chmodSync(archive, 0o600);

      let spawns = 0;
      const result = await swapWakeableHistory(
        "s1",
        "antigravity",
        archive,
        "/tmp/pmcp.sock",
        undefined,
        {
          detach: true,
          request: async (_socket, req) => {
            if (req["op"] === "spawn") {
              spawns += 1;
              if (spawns === 1) return { ok: false, code: "conflict" };
              return { ok: true, id: "s9" };
            }
            return { ok: true };
          },
        },
      );

      expect(spawns).toBe(2);
      expect(result).toEqual({
        ok: true,
        previous: "s1",
        id: "s9",
        name: "s9",
        runtime: "antigravity",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

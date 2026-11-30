import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { HookInput } from "../../../../src/hooks/contract.js";
import { notifyHost } from "../../../../src/hooks/policies/sessions/pty-events.js";
import type { SessionRecord } from "../../../../src/sessions/types.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function startSocket(): Promise<{
  socket: string;
  received: Record<string, unknown>[];
  close: () => Promise<void>;
}> {
  const dir = mkdtempSync(join(tmpdir(), "pmcp-pty-events-"));
  dirs.push(dir);
  const socket = join(dir, "d.sock");
  const received: Record<string, unknown>[] = [];
  const server = createServer((conn) => {
    let buf = "";
    conn.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        if (line.trim()) received.push(JSON.parse(line));
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socket, () =>
      resolve({
        socket,
        received,
        close: () => new Promise((done) => server.close(() => done())),
      }),
    );
  });
}

function makeInput(overrides: Partial<HookInput>): HookInput {
  return {
    contract: 2,
    runtime: "claude",
    event: "session_start",
    session: { id: "ses-1" },
    cwd: "/tmp",
    projectRoot: "/tmp",
    ...overrides,
  };
}

async function waitForCount(
  arr: unknown[],
  want: number,
  timeoutMs = 1500,
): Promise<void> {
  const start = Date.now();
  while (arr.length < want && Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe("pty-events notifyHost", () => {
  it("emits tool_start, tool_end, waiting, permission, turn_end and session_end while ignoring idle_prompt", async () => {
    const srv = await startSocket();
    try {
      const record: SessionRecord = {
        session: "ses-1",
        runtime: "claude",
        cwd: "/tmp",
        status: "idle",
        updatedAt: new Date().toISOString(),
        pty: { socket: srv.socket, session: "s5", instance: "1-9" },
      };

      notifyHost(record, makeInput({ event: "session_start" }));
      notifyHost(record, makeInput({ event: "prompt" }));
      notifyHost(
        record,
        makeInput({
          event: "before_tool",
          tool: { kind: "shell", native: "Bash", paths: [] },
        }),
      );
      notifyHost(
        record,
        makeInput({
          event: "after_tool",
          tool: { kind: "shell", native: "Bash", paths: [] },
        }),
      );
      notifyHost(
        record,
        makeInput({
          event: "notification",
          notification: { type: "idle_prompt", message: "waiting for input" },
        }),
      );
      notifyHost(
        record,
        makeInput({
          event: "notification",
          notification: {
            type: "elicitation_dialog",
            message: "Select option",
          },
        }),
      );
      notifyHost(
        record,
        makeInput({
          event: "notification",
          notification: { type: "permission_prompt", message: "Allow Bash?" },
        }),
      );
      notifyHost(
        record,
        makeInput({ event: "stop", stop: { lastMessage: "all done" } }),
      );
      notifyHost(record, makeInput({ event: "session_end" }));

      await waitForCount(srv.received, 8);
      const kinds = srv.received.map((e) => e["kind"]).sort();
      expect(kinds).toEqual([
        "permission",
        "session_end",
        "session_start",
        "tool_end",
        "tool_start",
        "turn_end",
        "turn_start",
        "waiting",
      ]);
      expect(
        srv.received.find((e) => e["kind"] === "tool_start"),
      ).toMatchObject({
        kind: "tool_start",
        tool: "Bash",
        harness: "claude",
      });
      expect(srv.received.find((e) => e["kind"] === "waiting")).toMatchObject({
        kind: "waiting",
        message: "elicitation_dialog",
      });
      expect(srv.received.find((e) => e["kind"] === "turn_end")).toMatchObject({
        kind: "turn_end",
        message: "all done",
      });
    } finally {
      await srv.close();
    }
  });
});

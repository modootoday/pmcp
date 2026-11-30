import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readAntigravityHistory } from "../../src/harness/continuity/antigravity-history.js";
import { archiveContinuityHistory } from "../../src/harness/continuity/history-archive.js";
import { openSqlite } from "../../src/storage/sqlite.js";

function varint(value: number | bigint): number[] {
  let n = BigInt(value);
  const out: number[] = [];
  do {
    let byte = Number(n & 127n);
    n >>= 7n;
    if (n > 0n) byte |= 128;
    out.push(byte);
  } while (n > 0n);
  return out;
}

function bytesField(key: number, payload: Uint8Array | string): Uint8Array {
  const data =
    typeof payload === "string" ? new TextEncoder().encode(payload) : payload;
  return Uint8Array.from([
    ...varint((key << 3) | 2),
    ...varint(data.length),
    ...data,
  ]);
}

function varintField(key: number, value: number | bigint): Uint8Array {
  return Uint8Array.from([...varint(key << 3), ...varint(value)]);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function metaTimestamp(seconds: number): Uint8Array {
  return bytesField(1, varintField(1, seconds));
}

describe("readAntigravityHistory", () => {
  it("reads direct user text, repeated item user prompts, and skips tool-only assistant steps", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pmcp-agy-hist-"));
    const dbPath = join(dir, "session.db");
    const archivePath = join(dir, "archive.jsonl");
    const sessionId = "047d4cec-df57-4af7-ab59-7f74079f07a3";
    try {
      const { db } = await openSqlite(dbPath, { readOnly: false });
      try {
        db.exec(
          "CREATE TABLE trajectory_meta (cascade_id TEXT); CREATE TABLE steps (idx INTEGER, step_type INTEGER, step_format INTEGER, step_payload BLOB, metadata BLOB);",
        );
        db.prepare("INSERT INTO trajectory_meta (cascade_id) VALUES (?)").run(
          sessionId,
        );
        const insert = db.prepare(
          "INSERT INTO steps (idx, step_type, step_format, step_payload, metadata) VALUES (?, ?, 0, ?, ?)",
        );
        // 0: repeated item prompt (field 19 -> repeated field 3 -> field 1)
        insert.run(
          0,
          14,
          bytesField(
            19,
            concat(
              bytesField(3, bytesField(1, "First prompt line")),
              bytesField(3, bytesField(1, "Second prompt line")),
            ),
          ),
          metaTimestamp(1_700_000_000),
        );
        // 1: thinking + tool-call-only assistant step (field 20 -> fields 3, 7; no field 1)
        insert.run(
          1,
          15,
          bytesField(
            20,
            concat(
              bytesField(3, "internal thought"),
              bytesField(7, "call_1 read_file"),
            ),
          ),
          metaTimestamp(1_700_000_005),
        );
        // 2: visible assistant reply (field 20 -> field 1)
        insert.run(
          2,
          15,
          bytesField(
            20,
            concat(
              bytesField(1, "Visible answer"),
              bytesField(3, "hidden thought"),
            ),
          ),
          metaTimestamp(1_700_000_010),
        );
        // 3: direct user prompt (field 19 -> field 2)
        insert.run(
          3,
          14,
          bytesField(19, bytesField(2, "Follow-up question")),
          metaTimestamp(1_700_000_020),
        );
      } finally {
        db.close();
      }

      const parsed = await readAntigravityHistory(dbPath);
      expect(parsed.id).toBe(sessionId);
      expect(parsed.rows.map((r) => [r.role, r.content])).toEqual([
        ["user", "First prompt line\nSecond prompt line"],
        ["assistant", ""],
        ["assistant", "Visible answer"],
        ["user", "Follow-up question"],
      ]);

      const archived = await archiveContinuityHistory({
        runtime: "antigravity",
        sessionId,
        source: dbPath,
        archive: archivePath,
        worktree: dir,
      });
      expect(archived.messages).toBe(3);
      const [, ...lines] = (await readFile(archivePath, "utf8"))
        .trimEnd()
        .split("\n");
      expect(lines.map((l) => JSON.parse(l).text)).toEqual([
        "First prompt line\nSecond prompt line",
        "Visible answer",
        "Follow-up question",
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

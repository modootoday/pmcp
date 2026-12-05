import { closeSync, existsSync, openSync, readSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";

import type { AuditLine } from "../types.js";

const CHUNK = 64 * 1024;

// The audit only grows, so it is read a chunk at a time and never held whole in memory.
function* linesOf(path: string): Generator<string> {
  const fd = openSync(path, "r");
  const decoder = new StringDecoder("utf8");
  const buffer = Buffer.alloc(CHUNK);
  let rest = "";
  try {
    for (;;) {
      const read = readSync(fd, buffer, 0, CHUNK, null);
      if (read === 0) break;
      const parts = (rest + decoder.write(buffer.subarray(0, read))).split(
        "\n",
      );
      rest = parts.pop() ?? "";
      yield* parts;
    }
    rest += decoder.end();
    if (rest) yield rest;
  } finally {
    closeSync(fd);
  }
}

function parsed(line: string): Record<string, unknown> | undefined {
  try {
    const entry: unknown = JSON.parse(line);
    if (entry && typeof entry === "object" && !Array.isArray(entry))
      return entry as Record<string, unknown>;
  } catch {
    return undefined;
  }
  return undefined;
}

// Lines naming one of the ids, in file order; a torn or foreign line is skipped, never fatal.
export function auditLinesFor(
  path: string,
  ids: ReadonlySet<string>,
): AuditLine[] {
  if (ids.size === 0 || !existsSync(path)) return [];
  const found: AuditLine[] = [];
  for (const line of linesOf(path)) {
    if (!line.trim()) continue;
    const entry = parsed(line);
    if (!entry) continue;
    if (typeof entry["id"] !== "string" || !ids.has(entry["id"])) continue;
    if (typeof entry["at"] !== "string" || typeof entry["event"] !== "string")
      continue;
    found.push(entry as AuditLine);
  }
  return found;
}

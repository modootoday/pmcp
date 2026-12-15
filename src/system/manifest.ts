import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import { SYSTEM_MANIFEST, under } from "./paths.js";

// /etc/pmcp/manifest.json: the files install wrote and their sha256. A file that is not in it,
// or whose bytes no longer match, was not written by pmcp and is never overwritten.
export interface Manifest {
  readonly version: 1;
  readonly files: Readonly<Record<string, string>>;
}

export function sha256(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex");
}

export function readManifest(root: string): Manifest | null {
  const file = under(root, SYSTEM_MANIFEST);
  if (!existsSync(file)) return null;
  const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<Manifest>;
  if (parsed.version !== 1 || typeof parsed.files !== "object" || !parsed.files)
    throw new Error(`${SYSTEM_MANIFEST} is not a pmcp manifest`);
  return { version: 1, files: parsed.files };
}

export function manifestText(files: Readonly<Record<string, string>>): string {
  const sorted = Object.fromEntries(
    Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  return `${JSON.stringify({ version: 1, files: sorted }, null, 2)}\n`;
}

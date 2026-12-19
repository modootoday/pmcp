import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import { SYSTEM_MANIFEST, SYSTEM_PENDING, under } from "./paths.js";

// /etc/pmcp/manifest.json: the files install wrote and their sha256. A file that is not in it,
// or whose bytes no longer match, was not written by pmcp and is never overwritten.
// manifest.next.json is the same for an install under way; it is gone once one finishes.
export interface Manifest {
  readonly version: 1;
  readonly files: Readonly<Record<string, string>>;
}

export function sha256(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex");
}

function readAt(root: string, path: string): Manifest | null {
  const file = under(root, path);
  if (!existsSync(file)) return null;
  const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<Manifest>;
  if (parsed.version !== 1 || typeof parsed.files !== "object" || !parsed.files)
    throw new Error(`${path} is not a pmcp manifest`);
  return { version: 1, files: parsed.files };
}

export function readManifest(root: string): Manifest | null {
  return readAt(root, SYSTEM_MANIFEST);
}

export function readPending(root: string): Manifest | null {
  return readAt(root, SYSTEM_PENDING);
}

export function manifestText(files: Readonly<Record<string, string>>): string {
  const sorted = Object.fromEntries(
    Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  return `${JSON.stringify({ version: 1, files: sorted }, null, 2)}\n`;
}

// One value naming a whole render: what the operator reviews and passes to install --expect.
export function renderDigest(files: Readonly<Record<string, string>>): string {
  return sha256(manifestText(files));
}

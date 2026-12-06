import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { isReservedKey } from "../mailbox/reach-keys.js";
import type { Receipt } from "../types.js";

// A marker is created once and never touched again, so its mtime is when it was written.
export function markerTime(path: string): number | undefined {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
}

const iso = (ms: number | undefined) =>
  ms === undefined ? undefined : new Date(ms).toISOString();

export function receiptsOf(inbox: string, id: string): Receipt[] {
  if (!existsSync(inbox)) return [];
  const receipts: Receipt[] = [];
  for (const key of readdirSync(inbox).sort()) {
    if (isReservedKey(key)) continue;
    const deliveredAt = iso(markerTime(join(inbox, key, `${id}.delivered`)));
    const ackedAt = iso(markerTime(join(inbox, key, `${id}.ack`)));
    if (!deliveredAt && !ackedAt) continue;
    receipts.push({
      key,
      ...(deliveredAt ? { deliveredAt } : {}),
      ...(ackedAt ? { ackedAt } : {}),
    });
  }
  return receipts;
}

// Every marker as <key>/<name>: one directory read per inbox key instead of a stat per question.
export function markersOf(inbox: string): ReadonlySet<string> {
  const found = new Set<string>();
  if (!existsSync(inbox)) return found;
  for (const key of readdirSync(inbox)) {
    let names: string[];
    try {
      names = readdirSync(join(inbox, key));
    } catch {
      continue;
    }
    for (const name of names) found.add(`${key}/${name}`);
  }
  return found;
}

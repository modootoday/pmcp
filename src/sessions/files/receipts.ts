import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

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

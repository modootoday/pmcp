import {
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

function mtimeOf(path: string): number | undefined {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
}

function create(path: string, now: number): boolean {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, "", { flag: "wx", mode: 0o600 });
  } catch {
    return false;
  }
  utimesSync(path, now / 1000, now / 1000);
  return true;
}

// One stat on the common path. A stale stamp is renamed away first, so of two processes that
// both saw it stale only the one whose rename and exclusive create succeed goes on.
export function stampDue(path: string, everyMs: number, now: number): boolean {
  const at = mtimeOf(path);
  if (at !== undefined && now - at < everyMs) return false;
  if (at === undefined) return create(path, now);
  const old = `${path}.${process.pid}-${Math.random().toString(16).slice(2, 10)}`;
  try {
    renameSync(path, old);
  } catch {
    return false;
  }
  const taken = mtimeOf(old);
  rmSync(old, { force: true });
  if (taken !== undefined && now - taken < everyMs) {
    create(path, taken);
    return false;
  }
  return create(path, now);
}

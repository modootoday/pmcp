import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { LOCK_FILE, POLICY_FILE, sha256 } from "../hooks/compiled.js";

// The projected policy.json and whether pmcp.lock pins its hash, as the hook would see it.
export function policyOnDisk(
  root: string,
): { text: string; locked: boolean } | null {
  const file = join(root, POLICY_FILE);
  if (!existsSync(file)) return null;
  const text = readFileSync(file, "utf8");
  // A lock that is not JSON verifies nothing; doctor reports it beside the outputs check.
  let lock: { outputs?: { path: string; sha256?: string }[] } = {};
  try {
    if (existsSync(join(root, LOCK_FILE)))
      lock = JSON.parse(readFileSync(join(root, LOCK_FILE), "utf8")) as {
        outputs?: { path: string; sha256?: string }[];
      };
  } catch {
    lock = {};
  }
  const entry = lock.outputs?.find((output) => output.path === POLICY_FILE);
  return { text, locked: entry?.sha256 === sha256(text) };
}

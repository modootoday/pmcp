import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import {
  LOCK_FILE,
  POLICY_FILE,
  readCompiled,
  type CompiledPolicy,
} from "../compiled.js";
import { checkoutOf } from "../../sessions/checkout.js";

export interface ProjectFound {
  readonly root: string;
  readonly policy: CompiledPolicy | null;
  // Why a bundle that was found is not used; the floor alone applies then.
  readonly problem?: string;
}

// The nearest projected bundle at or above the working directory, verified against pmcp.lock
// without the user-writable verdict cache.
export function projectPolicy(cwd: string): ProjectFound {
  for (let dir = resolve(cwd); ;) {
    if (existsSync(join(dir, POLICY_FILE))) {
      try {
        return { root: dir, policy: readCompiled(dir, { cache: false }) };
      } catch (error) {
        const problem = error instanceof Error ? error.message : String(error);
        return { root: dir, policy: null, problem };
      }
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  const root = checkoutOf(cwd)?.root ?? resolve(cwd);
  return { root, policy: null, ...missingBundle(root) };
}

// A checkout whose pmcp.lock pins a bundle that is gone lost its own guards.
function missingBundle(root: string): { problem?: string } {
  try {
    const lock = readFileSync(join(root, LOCK_FILE), "utf8");
    if (!lock.includes(POLICY_FILE)) return {};
    return { problem: `pmcp.lock lists ${POLICY_FILE}, which is missing` };
  } catch {
    return {};
  }
}

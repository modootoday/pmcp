import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { POLICY_FILE, readCompiled, type CompiledPolicy } from "../compiled.js";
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
  return { root: checkoutOf(cwd)?.root ?? resolve(cwd), policy: null };
}

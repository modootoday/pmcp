import { readFileSync } from "node:fs";

import type { CompiledPolicy } from "../compiled.js";

export const SYSTEM_POLICY_NAME = "policy.json";

// The floor is root-owned, so it is trusted as read; anything that is not a system policy is
// an error, and the entry refuses the tool call.
export function readFloor(file: string): CompiledPolicy {
  const policy = JSON.parse(readFileSync(file, "utf8")) as CompiledPolicy;
  if (
    policy === null ||
    typeof policy !== "object" ||
    policy.contract !== 2 ||
    !Array.isArray(policy.guards) ||
    !Array.isArray(policy.targets) ||
    !policy.system ||
    typeof policy.system.env !== "object" ||
    !Array.isArray(policy.system.protect?.projectFiles)
  )
    throw new Error(`${file} is not a pmcp system policy`);
  return policy;
}

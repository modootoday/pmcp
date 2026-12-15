import type { CompiledPolicy } from "../../hooks/compiled.js";
import { mergePolicies } from "../../hooks/system-entry/merge.js";

export interface EffectiveGuard {
  readonly mode: string;
  readonly tier: "system" | "project";
}

// The modes the system hook applies on this host: the installed floor merged with the project,
// each named by the tier that set it. Without a floor the project's own modes apply.
export function effectiveGuards(
  floor: CompiledPolicy | undefined,
  project: CompiledPolicy | null,
): {
  readonly policy: CompiledPolicy | null;
  readonly guards: ReadonlyMap<string, EffectiveGuard>;
} {
  const policy = floor ? mergePolicies(floor, project) : project;
  const fromFloor = new Map(
    (floor?.guards ?? []).map((guard) => [guard.id, guard.mode]),
  );
  const guards = new Map<string, EffectiveGuard>();
  for (const guard of policy?.guards ?? []) {
    const floorMode = fromFloor.get(guard.id);
    const tier = floorMode === guard.mode ? "system" : "project";
    guards.set(guard.id, { mode: guard.mode, tier });
  }
  return { policy, guards };
}

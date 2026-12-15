import type { CompiledGuard, CompiledPolicy } from "../compiled.js";
import type { Mode, RuntimeId } from "../contract.js";

const RANK: Readonly<Record<Mode, number>> = {
  off: 0,
  observe: 1,
  warn: 2,
  ask: 3,
  graded: 4,
  deny: 5,
};

export function stricter(a: Mode, b: Mode): Mode {
  return RANK[b] > RANK[a] ? b : a;
}

// A floor guard keeps its options: the project may only raise its mode.
function mergeGuards(
  floor: readonly CompiledGuard[],
  project: readonly CompiledGuard[],
): CompiledGuard[] {
  const merged = new Map(floor.map((guard) => [guard.id, guard]));
  for (const guard of project) {
    const base = merged.get(guard.id);
    if (!base) {
      merged.set(guard.id, guard);
      continue;
    }
    merged.set(guard.id, { ...base, mode: stricter(base.mode, guard.mode) });
  }
  return [...merged.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}

function mergeLowering(
  floor: CompiledPolicy["lowering"],
  project: CompiledPolicy["lowering"],
): CompiledPolicy["lowering"] {
  const merged: Partial<Record<RuntimeId, { ask: "deny" | "warn" }>> = {};
  for (const id of Object.keys({ ...floor, ...project }) as RuntimeId[]) {
    const asks = [floor[id]?.ask, project[id]?.ask];
    merged[id] = { ask: asks.includes("deny") ? "deny" : "warn" };
  }
  return merged;
}

// The floor plus what the project adds. Targets, the emergency switch, failure handling and the
// protected system paths come from the floor alone; bookkeeping (state, logs, sessions) and the
// project's own checks come from the project.
export function mergePolicies(
  floor: CompiledPolicy,
  project: CompiledPolicy | null,
): CompiledPolicy {
  if (!project) return floor;
  return {
    contract: 2,
    ...(project.policySha256 ? { policySha256: project.policySha256 } : {}),
    targets: floor.targets,
    ...(floor.emergencyOffFile
      ? { emergencyOffFile: floor.emergencyOffFile }
      : {}),
    ...(floor.failure ? { failure: floor.failure } : {}),
    ...(project.failureCalls ? { failureCalls: project.failureCalls } : {}),
    ...(project.stateDir ? { stateDir: project.stateDir } : {}),
    ...(project.logFile ? { logFile: project.logFile } : {}),
    log: project.log,
    sessions: project.sessions,
    guards: mergeGuards(floor.guards, project.guards),
    custom: project.custom,
    ...(project.external ? { external: project.external } : {}),
    lowering: mergeLowering(floor.lowering, project.lowering),
    ...(floor.system ? { system: floor.system } : {}),
  };
}

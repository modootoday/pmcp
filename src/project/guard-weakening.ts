import type { CompiledPolicy } from "../hooks/compiled.js";
import type { Mode } from "../hooks/contract.js";
import { policyOnDisk } from "./policy-on-disk.js";

// A projection that would switch a guard off is shown to the operator before it is written:
// a session may edit pmcp.toml, and pmcp project would otherwise carry the edit into the bundle.

const RANK: Readonly<Record<Mode, number>> = {
  deny: 5,
  graded: 4,
  ask: 3,
  warn: 2,
  observe: 1,
  off: 0,
};

type Policy = Pick<
  CompiledPolicy,
  "targets" | "guards" | "custom" | "external" | "lowering" | "emergencyOffFile"
>;

function modes(policy: Policy | null): Map<string, Mode> {
  const found = new Map<string, Mode>();
  for (const guard of policy?.guards ?? []) found.set(guard.id, guard.mode);
  // A custom guard without a mode denies.
  for (const entry of policy?.custom ?? [])
    found.set(`custom.${entry.name}`, entry.mode ?? "deny");
  for (const entry of policy?.external ?? [])
    found.set(`external.${entry.name}`, entry.mode);
  return found;
}

// What the next policy lets through that the current one did not, one line per change.
export function guardWeakening(
  current: Policy | null,
  next: Policy | null,
): string[] {
  if (!current) return [];
  const changes: string[] = [];
  const after = modes(next);
  for (const [id, mode] of modes(current)) {
    const now = after.get(id);
    // The compiled policy leaves out a guard set to off, so removed and off read the same.
    if (now === undefined) {
      changes.push(`${id} ${mode} -> off`);
      continue;
    }
    if (RANK[now] < RANK[mode]) changes.push(`${id} ${mode} -> ${now}`);
  }
  const targets = new Set(next?.targets ?? []);
  for (const runtime of current.targets ?? [])
    if (!targets.has(runtime)) changes.push(`targets: ${runtime} removed`);
  for (const [runtime, lowered] of Object.entries(current.lowering ?? {})) {
    const now = next?.lowering?.[runtime as keyof Policy["lowering"]];
    if (lowered && now && RANK[now.ask] < RANK[lowered.ask])
      changes.push(`${runtime} ask fallback ${lowered.ask} -> ${now.ask}`);
  }
  // A new off switch may name a file that already exists, which turns every guard off.
  const off = next?.emergencyOffFile;
  if (off !== undefined && off !== current.emergencyOffFile)
    changes.push(`emergency_off_file -> ${off}`);
  return changes;
}

// The policy pmcp.lock pins on disk; null for a first projection or one the lock does not match.
export function lockedPolicy(root: string): Policy | null {
  const disk = policyOnDisk(root);
  if (!disk?.locked) return null;
  try {
    return JSON.parse(disk.text) as Policy;
  } catch {
    return null;
  }
}

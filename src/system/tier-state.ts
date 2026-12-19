import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { CompiledPolicy } from "../hooks/compiled.js";
import { claudeProblems, codexProblems } from "./managed-checks.js";
import { readManifest, readPending, sha256 } from "./manifest.js";
import { nodeProblem } from "./node-owner.js";
import {
  CLAUDE_MANAGED,
  CODEX_REQUIREMENTS,
  MANAGED_DIRS,
  SYSTEM_HOOK,
  SYSTEM_MANIFEST,
  SYSTEM_POLICY,
  under,
} from "./paths.js";

export interface TierState {
  // Installed as rendered, holding the floor, and every file and directory of it root's.
  readonly valid: boolean;
  readonly present: boolean;
  readonly problems: readonly string[];
  readonly policySha256?: string;
  // The runtimes whose managed files turn managed-only mode on, so project hooks do not run.
  readonly managedOnly: readonly ("claude" | "codex")[];
  // The installed floor, for showing the modes that apply.
  readonly floor?: CompiledPolicy;
}

const WRITABLE_BY_OTHERS = 0o022;

// Claude applies a managed file whoever owns it, so pmcp checks ownership itself: a file or a
// directory the agents' user can write is a tier that user can take away.
function ownershipProblems(
  root: string,
  path: string,
  owner: number,
): string[] {
  const full = under(root, path);
  let info;
  try {
    info = lstatSync(full);
  } catch {
    return [];
  }
  const problems: string[] = [];
  if (info.isSymbolicLink()) return [`${path} is a symlink`];
  if (info.uid !== owner) problems.push(`${path} is owned by uid ${info.uid}`);
  if ((info.mode & WRITABLE_BY_OTHERS) !== 0)
    problems.push(`${path} is writable by group or others`);
  if (!info.isDirectory()) return problems;
  for (const name of readdirSync(full).sort())
    problems.push(...ownershipProblems(root, join(path, name), owner));
  return problems;
}

function read(root: string, path: string): string | null {
  try {
    return readFileSync(under(root, path), "utf8");
  } catch {
    return null;
  }
}

function parseFloor(text: string): CompiledPolicy | null {
  try {
    const policy = JSON.parse(text) as CompiledPolicy;
    return policy.system ? policy : null;
  } catch {
    return null;
  }
}

// Each installed file must be the one install recorded; a hand edit or a stopped install shows.
function manifestProblems(root: string): string[] {
  let manifest;
  let pending;
  try {
    manifest = readManifest(root);
    pending = readPending(root);
  } catch (error) {
    return [(error as Error).message];
  }
  if (manifest === null) return [`${SYSTEM_MANIFEST} is absent`];
  const problems = pending
    ? ["an install stopped part way; run pmcp system install again"]
    : [];
  for (const path of [SYSTEM_POLICY, SYSTEM_HOOK]) {
    const bytes = read(root, path);
    if (bytes === null) problems.push(`${path} is absent`);
    else if (manifest.files[path] !== sha256(bytes))
      problems.push(`${path} differs from what install wrote`);
  }
  return problems;
}

function floorProblems(
  root: string,
  floor: CompiledPolicy,
  owner: number,
): string[] {
  const problems: string[] = [];
  if (floor.targets.includes("claude"))
    problems.push(...claudeProblems(read(root, CLAUDE_MANAGED)));
  if (floor.targets.includes("codex"))
    problems.push(...codexProblems(read(root, CODEX_REQUIREMENTS)));
  const node = floor.system?.node;
  const unsafe = node
    ? nodeProblem(root, node, owner)
    : "the floor names no node";
  if (unsafe) problems.push(unsafe);
  return problems;
}

// owner is root (0) on a host; tests pass their own uid with a scratch root.
export function systemTierState(root = "/", owner = 0): TierState {
  const policy = read(root, SYSTEM_POLICY);
  if (policy === null)
    return {
      valid: false,
      present: false,
      problems: [`${SYSTEM_POLICY} is absent`],
      managedOnly: [],
    };
  const floor = parseFloor(policy);
  const problems = [
    ...MANAGED_DIRS.flatMap((dir) => ownershipProblems(root, dir, owner)),
    ...manifestProblems(root),
    ...(floor
      ? floorProblems(root, floor, owner)
      : [`${SYSTEM_POLICY} is not a system policy`]),
  ];
  const managedOnly: ("claude" | "codex")[] = [];
  if (claudeProblems(read(root, CLAUDE_MANAGED)).length === 0)
    managedOnly.push("claude");
  if (codexProblems(read(root, CODEX_REQUIREMENTS)).length === 0)
    managedOnly.push("codex");
  return {
    valid: problems.length === 0,
    present: true,
    problems,
    policySha256: sha256(policy),
    managedOnly,
    ...(floor ? { floor } : {}),
  };
}

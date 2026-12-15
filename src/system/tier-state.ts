import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { sha256 } from "./manifest.js";
import {
  CLAUDE_MANAGED,
  CODEX_REQUIREMENTS,
  MANAGED_DIRS,
  SYSTEM_POLICY,
  under,
} from "./paths.js";

export interface TierState {
  // Installed and every file and directory of it owned by root with no group or other write.
  readonly valid: boolean;
  readonly present: boolean;
  readonly problems: readonly string[];
  readonly policySha256?: string;
  // The runtimes whose managed files turn managed-only mode on, so project hooks do not run.
  readonly managedOnly: readonly ("claude" | "codex")[];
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

function claudeManagedOnly(text: string | null): boolean {
  if (text === null) return false;
  try {
    return (
      (JSON.parse(text) as { allowManagedHooksOnly?: unknown })
        .allowManagedHooksOnly === true
    );
  } catch {
    return false;
  }
}

function codexManagedOnly(text: string | null): boolean {
  if (text === null) return false;
  return /^allow_managed_hooks_only\s*=\s*true\s*$/mu.test(text);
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
  const problems = MANAGED_DIRS.flatMap((dir) =>
    ownershipProblems(root, dir, owner),
  );
  const managedOnly: ("claude" | "codex")[] = [];
  if (claudeManagedOnly(read(root, CLAUDE_MANAGED))) managedOnly.push("claude");
  if (codexManagedOnly(read(root, CODEX_REQUIREMENTS)))
    managedOnly.push("codex");
  return {
    valid: problems.length === 0,
    present: true,
    problems,
    policySha256: sha256(policy),
    managedOnly,
  };
}

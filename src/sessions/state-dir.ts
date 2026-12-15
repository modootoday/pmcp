import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { gitCommonDir } from "./checkout.js";
import { expandPath } from "./paths.js";

export function stateHome(
  env: Readonly<Record<string, string | undefined>>,
): string {
  return env["XDG_STATE_HOME"] || join(homedir(), ".local", "state");
}

// One id per repository, so every worktree of it shares the same directories.
export function projectStateId(root: string): string {
  const anchor = gitCommonDir(root) ?? realpathSync(root);
  return createHash("sha256").update(anchor).digest("hex").slice(0, 16);
}

// Share state across worktrees because they coordinate through one repository.
export function projectStateDir(
  root: string,
  override?: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  if (override) return expandPath(root, override);
  return join(stateHome(env), "pmcp", "projects", projectStateId(root));
}

// Per checkout, not per repository: two desks of one repository may hold different policies.
// Readable rather than hashed, so the hook reads it without node:crypto; too long a name is hashed.
export function checkoutStateKey(root: string): string {
  const key = encodeURIComponent(realpathSync(root));
  if (key.length <= 200) return key;
  return createHash("sha256").update(key).digest("hex");
}

// The operator-approved policies, outside every path pmcp.toml can name: the [sessions]
// state_dir override is not consulted on purpose.
export function policyApprovalsDir(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return join(stateHome(env), "pmcp", "policy-approvals");
}

export function policyApprovalDir(
  root: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return join(policyApprovalsDir(env), checkoutStateKey(root));
}

// Files moved out of a checkout, kept where no checkout, clean or full-tree scan reaches them.
export function displacedDir(
  root: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return join(stateHome(env), "pmcp", "displaced", projectStateId(root));
}

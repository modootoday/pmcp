import { readFileSync } from "node:fs";
import { join } from "node:path";

import { policyApprovalDir } from "../sessions/state-dir.js";

// The record pmcp project keeps of the policy the operator approved for a checkout, read by the
// hook on every call; only the small record is read, never hashed.
export const APPROVED_RECORD = "approved.json";
export const APPROVED_POLICY = "policy.json";

export type ApprovalHow = "operator" | "first";

export interface ApprovedRecordFile {
  readonly sha256: string;
  readonly operator: {
    readonly via: "tty" | "token";
    readonly tokenFile?: string;
  };
  readonly approvedAt: string;
  readonly how: ApprovalHow;
}

// null: no record. A record that cannot be read has no sha, so it matches no policy.
export function readApproved(
  root: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): { readonly sha256: string | null } | null {
  let text: string;
  try {
    text = readFileSync(
      join(policyApprovalDir(root, env), APPROVED_RECORD),
      "utf8",
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    return { sha256: null };
  }
  try {
    const sha = (JSON.parse(text) as Partial<ApprovedRecordFile>).sha256;
    return { sha256: typeof sha === "string" ? sha : null };
  } catch {
    return { sha256: null };
  }
}

// The emergency switch of the approved policy, which stays the operator's while the projected
// policy is not the approved one.
export function approvedOffFile(
  root: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  try {
    const text = readFileSync(
      join(policyApprovalDir(root, env), APPROVED_POLICY),
      "utf8",
    );
    const file = (JSON.parse(text) as { emergencyOffFile?: unknown })
      .emergencyOffFile;
    return typeof file === "string" ? file : undefined;
  } catch {
    return undefined;
  }
}

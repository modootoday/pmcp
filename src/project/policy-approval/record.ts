import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import {
  APPROVED_POLICY,
  APPROVED_RECORD,
  type ApprovalHow,
  type ApprovedRecordFile,
} from "../../hooks/approved-policy.js";
import { sha256, type CompiledPolicy } from "../../hooks/compiled.js";
import type { OperatorSettings } from "../../sessions/operator.js";

export interface ApprovedRecord {
  // null when the record cannot be read or its policy copy no longer matches it.
  readonly sha256: string | null;
  readonly operator: OperatorSettings;
  readonly policy: CompiledPolicy | null;
  readonly approvedAt?: string;
  readonly how?: ApprovalHow;
}

function operatorOf(
  raw: ApprovedRecordFile["operator"] | undefined,
): OperatorSettings {
  if (raw?.via === "token" && typeof raw.tokenFile === "string")
    return { via: "token", tokenFile: raw.tokenFile };
  return { via: "tty" };
}

// A damaged record still exists: it then matches no policy and asks for the terminal.
const DAMAGED: ApprovedRecord = {
  sha256: null,
  operator: { via: "tty" },
  policy: null,
};

export function readRecord(dir: string): ApprovedRecord | null {
  let raw: Partial<ApprovedRecordFile>;
  try {
    raw = JSON.parse(
      readFileSync(join(dir, APPROVED_RECORD), "utf8"),
    ) as Partial<ApprovedRecordFile>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    return DAMAGED;
  }
  const operator = operatorOf(raw.operator);
  let text: string;
  try {
    text = readFileSync(join(dir, APPROVED_POLICY), "utf8");
  } catch {
    return { ...DAMAGED, operator };
  }
  if (typeof raw.sha256 !== "string" || raw.sha256 !== sha256(text))
    return { ...DAMAGED, operator };
  let policy: CompiledPolicy | null;
  try {
    policy = JSON.parse(text) as CompiledPolicy;
  } catch {
    policy = null;
  }
  return {
    sha256: raw.sha256,
    operator,
    policy,
    ...(typeof raw.approvedAt === "string"
      ? { approvedAt: raw.approvedAt }
      : {}),
    ...(raw.how === "operator" || raw.how === "first" ? { how: raw.how } : {}),
  };
}

function privateFile(path: string, text: string): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text, { mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, path);
}

// The policy copy goes first, so a reader never sees a record whose copy is older.
export function writeRecord(
  dir: string,
  policyText: string,
  operator: OperatorSettings,
  how: ApprovalHow,
  now = new Date(),
): ApprovedRecordFile {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const record: ApprovedRecordFile = {
    sha256: sha256(policyText),
    operator,
    approvedAt: now.toISOString(),
    how,
  };
  privateFile(join(dir, APPROVED_POLICY), policyText);
  privateFile(
    join(dir, APPROVED_RECORD),
    `${JSON.stringify(record, null, 2)}\n`,
  );
  return record;
}

export function removeRecord(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

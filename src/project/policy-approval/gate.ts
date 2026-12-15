import { sha256, type CompiledPolicy } from "../../hooks/compiled.js";
import {
  requireOperator,
  type OperatorProbe,
  type OperatorSettings,
} from "../../sessions/operator.js";
import { policyApprovalDir } from "../../sessions/state-dir.js";
import { guardWeakening, lockedPolicy } from "../guard-weakening.js";
import { policyText } from "../hook-bundle.js";
import { readRecord, removeRecord, writeRecord } from "./record.js";

// Every writer of the bundle passes here before it writes: a session may edit pmcp.toml, the
// lock and policy.json, but not the record kept outside the project of what the operator approved.

export interface PolicyGateInput {
  readonly root: string;
  readonly policy: CompiledPolicy | null;
  // [sessions.operator] as the working pmcp.toml says; read only when no record exists.
  readonly operator: () => OperatorSettings;
  readonly probe: OperatorProbe;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface PolicyGate {
  readonly sha: string | null;
  readonly weakened: readonly string[];
  readonly operatorChanges: readonly string[];
  // Called once the projection is written.
  commit(now?: Date): void;
}

function describe(settings: OperatorSettings): string {
  return settings.via === "token" ? `token (${settings.tokenFile})` : "tty";
}

function operatorChanges(
  before: OperatorSettings,
  after: OperatorSettings,
): string[] {
  const from = describe(before);
  const to = describe(after);
  return from === to ? [] : [`operator ${from} -> ${to}`];
}

export function policySha(policy: CompiledPolicy | null): string | null {
  return policy ? sha256(policyText(policy)) : null;
}

export function gatePolicy(input: PolicyGateInput): PolicyGate {
  const text = input.policy ? policyText(input.policy) : null;
  const sha = policySha(input.policy);
  const dir = policyApprovalDir(input.root, input.env);
  const record = readRecord(dir);
  if (record !== null && record.sha256 !== null && record.sha256 === sha)
    return { sha, weakened: [], operatorChanges: [], commit: () => {} };
  const write =
    (settings: OperatorSettings, how: "operator" | "first") => (now?: Date) => {
      if (text === null) {
        removeRecord(dir);
        return;
      }
      writeRecord(dir, text, settings, how, now);
    };
  if (record === null) {
    const weakened = guardWeakening(lockedPolicy(input.root), input.policy);
    const settings = input.operator();
    if (weakened.length > 0)
      requireOperator(
        `pmcp project that weakens guards (${weakened.join(", ")})`,
        settings,
        input.probe,
      );
    // A host without a record keeps working; its first projection becomes the approved one.
    const commit = text === null ? () => {} : write(settings, "first");
    return { sha, weakened, operatorChanges: [], commit };
  }
  const weakened = guardWeakening(record.policy, input.policy);
  const detail = weakened.length > 0 ? ` (${weakened.join(", ")})` : "";
  // The record's own settings decide, so editing [sessions.operator] does not move the check.
  requireOperator(
    `pmcp project that changes the operator-approved guard policy${detail}`,
    record.operator,
    input.probe,
  );
  const settings = input.operator();
  return {
    sha,
    weakened,
    operatorChanges: operatorChanges(record.operator, settings),
    commit: write(settings, "operator"),
  };
}

import { ArgumentError, type CommandContext } from "../../cli/command.js";
import {
  gatePolicy,
  policySha,
  type PolicyGate,
} from "../../project/policy-approval/gate.js";
import type { ProjectSpec } from "../../project/spec.js";
import {
  operatorProbe,
  operatorSettingsFor,
} from "../../sessions/operator-cli.js";

// The record lives where the hook looks, and the hook reads the environment it was started in.
export function gateFor(
  context: CommandContext,
  spec: ProjectSpec,
): PolicyGate {
  const gate = gatePolicy({
    root: spec.root,
    policy: spec.hookBundle?.policy ?? null,
    operator: () => operatorSettingsFor(context),
    probe: operatorProbe(context),
  });
  for (const change of gate.weakened)
    context.ui.warn(`guard weakened: ${change}`);
  for (const change of gate.operatorChanges)
    context.ui.warn(`operator settings changed: ${change}`);
  return gate;
}

// add and remove gate the policy before they change any source; they never change the policy,
// and a projection that would bring a different one than was approved writes nothing.
export function samePolicy(gate: PolicyGate, spec: ProjectSpec): void {
  if (policySha(spec.hookBundle?.policy ?? null) !== gate.sha)
    throw new ArgumentError(
      "the guard policy changed while the project was edited; run pmcp project",
    );
}

import type { Finding } from "../../project/doctor.js";
import type { TierState } from "../../system/index.js";

const CHECK = "system tier";

// Absent is not a failure: without a system tier the project hooks are a speed bump only, as
// docs/hooks.md says. A tier the agents' user could change is reported as no tier at all.
export function systemFindings(
  state: TierState,
  projectHooks: boolean,
): Finding[] {
  if (!state.present)
    return [
      {
        tool: "system",
        check: CHECK,
        status: "skip",
        detail: "absent; the project hooks alone are a speed bump",
      },
    ];
  if (!state.valid)
    return [
      {
        tool: "system",
        check: CHECK,
        status: "warn",
        detail: `no system tier: ${state.problems.slice(0, 3).join("; ")}`,
      },
    ];
  const findings: Finding[] = [
    {
      tool: "system",
      check: CHECK,
      status: "ok",
      detail: `policy sha256 ${state.policySha256}`,
    },
  ];
  if (!projectHooks) return findings;
  const skipped = state.managedOnly.join(", ");
  findings.push({
    tool: "system",
    check: "project hooks",
    status: "ok",
    detail:
      state.managedOnly.length > 0
        ? `redundant in ${skipped}: managed-only mode skips them and the system hook reads the bundle as data`
        : "still run beside the system hook; managed-only mode is off",
  });
  return findings;
}

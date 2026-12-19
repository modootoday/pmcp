import { RUNTIME_IDS, type RuntimeId } from "../hooks/contract.js";
import { RUNTIMES } from "../hooks/runtimes/index.js";
import type { CompiledPolicy } from "../hooks/compiled.js";
import { featureCatalog, type FeatureNeeds } from "./features/catalog.js";
import { effectiveGuards } from "./features/effective.js";
import { featureSupport, readMeasurement } from "./features/support.js";
import { codexTrust, codexTrustKeys } from "./features/trust.js";
import { policyOnDisk } from "./policy-on-disk.js";
import type { ProjectSpec } from "./spec.js";

export interface FeatureRow {
  readonly feature: string;
  readonly enabled: "toml" | "auto" | "system" | "default-off";
  readonly projected: "yes" | "drift" | "no" | "-";
  readonly claude: string;
  readonly codex: string;
  readonly codexTrust: string;
  // Support per runtime; claude and codex above repeat their cells for older readers.
  readonly cells: Readonly<Record<RuntimeId, string>>;
  // With a system tier installed: the mode the system hook applies and the tier that set it.
  readonly mode?: string;
}

function nativeEvents(needs: FeatureNeeds): string[] {
  return needs.events.flatMap(
    (event) => RUNTIMES.codex.nativeEvent(event) ?? [],
  );
}

function enabledSource(
  on: boolean,
  source: string | undefined,
): FeatureRow["enabled"] {
  if (!on) return "default-off";
  return source === "auto" ? "auto" : "toml";
}

function projectionState(
  on: boolean,
  disk: ReturnType<typeof policyOnDisk>,
  expected: string,
): FeatureRow["projected"] {
  if (!on) return "-";
  if (!disk) return "no";
  return disk.text === expected && disk.locked ? "yes" : "drift";
}

function modeCell(
  on: boolean,
  guard: { mode: string; tier: string } | undefined,
): string {
  if (guard) return `${guard.mode} (${guard.tier})`;
  return on ? "on (project)" : "-";
}

export function featureRows(
  spec: ProjectSpec,
  options: {
    home: string;
    env: Readonly<Record<string, string | undefined>>;
    floor?: CompiledPolicy;
  },
): FeatureRow[] {
  const own = spec.hookBundle?.policy ?? null;
  const expected = own ? `${JSON.stringify(own, null, 2)}\n` : "";
  const effective = effectiveGuards(options.floor, own);
  const policy = effective.policy;
  const disk = policyOnDisk(spec.root);
  const keys = codexTrustKeys(options.home, options.env);
  const measurements = Object.fromEntries(
    RUNTIME_IDS.map((id) => [id, readMeasurement(id)]),
  ) as Record<RuntimeId, ReturnType<typeof readMeasurement>>;
  const active = new Set([
    ...(policy?.guards ?? []).map((guard) => guard.id),
    ...(policy?.custom ?? []).map((entry) => `custom.${entry.name}`),
    ...(policy?.external ?? []).map((entry) => `external.${entry.name}`),
  ]);
  return featureCatalog(policy).map((needs) => {
    const on = active.has(needs.id);
    const source = spec.featureSources?.[needs.id];
    const guard = effective.guards.get(needs.id);
    const bySystem = guard?.tier === "system" && guard.mode !== "off";
    const enabled = bySystem ? "system" : enabledSource(on, source);
    const projected = bySystem ? "-" : projectionState(on, disk, expected);
    const cell = (runtime: RuntimeId) => {
      if (!on || !policy?.targets.includes(runtime)) return "-";
      const support = featureSupport(needs, measurements[runtime]);
      const lowered =
        policy.lowering[runtime] && needs.outputs.includes("ask")
          ? ` (ask->${policy.lowering[runtime]!.ask})`
          : "";
      return `${support}${lowered}`;
    };
    const trust =
      on && policy?.targets.includes("codex")
        ? codexTrust(spec.root, nativeEvents(needs), keys)
        : "-";
    const cells = Object.fromEntries(
      RUNTIME_IDS.map((id) => [id, cell(id)]),
    ) as Record<RuntimeId, string>;
    return {
      feature: needs.id,
      enabled,
      projected,
      claude: cells.claude,
      codex: cells.codex,
      codexTrust: trust,
      cells,
      ...(options.floor ? { mode: modeCell(on, guard) } : {}),
    };
  });
}

import { isAbsolute } from "node:path";

export type SystemTarget = "claude" | "codex";

export interface SystemSettings {
  readonly targets: readonly SystemTarget[];
  // The agents' user's home: protected paths are under it and Claude's managed env pins it.
  readonly home: string;
  readonly path: string;
  readonly node: string;
  readonly timeoutSec: number;
  readonly enabledPlugins: readonly string[];
  readonly emergencyOffFile?: string;
  // [system.guards], read as [hooks.guards] is.
  readonly guards: Readonly<Record<string, unknown>>;
}

export class SystemSettingsError extends Error {}

const KEYS = [
  "targets",
  "home",
  "path",
  "node",
  "timeout_sec",
  "enabled_plugins",
  "emergency_off_file",
  "guards",
];
const TARGETS: readonly SystemTarget[] = ["claude", "codex"];
const DEFAULT_PATH =
  "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
const DEFAULT_NODE = "/usr/bin/node";
const DEFAULT_TIMEOUT_SEC = 30;

function table(value: unknown, name: string): Record<string, unknown> {
  if (value === undefined) return {};
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new SystemSettingsError(`${name} must be a table`);
  return value as Record<string, unknown>;
}

function strings(value: unknown, name: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string"))
    throw new SystemSettingsError(`[system] ${name} must be a list of strings`);
  return value as string[];
}

function absolute(value: unknown, name: string, fallback?: string): string {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== "string" || !isAbsolute(value))
    throw new SystemSettingsError(`[system] ${name} must be an absolute path`);
  return value;
}

function targetsOf(value: unknown): SystemTarget[] {
  if (value === undefined) return [...TARGETS];
  const named = strings(value, "targets");
  const unknown = named.find(
    (name) => !(TARGETS as readonly string[]).includes(name),
  );
  if (unknown)
    throw new SystemSettingsError(
      `[system] targets: ${unknown} has no system tier; use ${TARGETS.join(" or ")}`,
    );
  if (named.length === 0)
    throw new SystemSettingsError("[system] targets names no runtime");
  return TARGETS.filter((id) => named.includes(id));
}

function timeoutOf(value: unknown): number {
  if (value === undefined) return DEFAULT_TIMEOUT_SEC;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1)
    throw new SystemSettingsError(
      "[system] timeout_sec must be a positive integer",
    );
  return value;
}

// The guards here run in every session of the host, so a project script cannot be one of them.
function guardsOf(value: unknown): Record<string, unknown> {
  const guards = table(value, "[system.guards]");
  for (const name of ["custom", "external"])
    if (guards[name] !== undefined)
      throw new SystemSettingsError(
        `[system.guards] ${name} runs project programs and stays in [hooks.guards]`,
      );
  return guards;
}

export function readSystemSettings(raw: unknown): SystemSettings {
  if (raw === undefined)
    throw new SystemSettingsError("the configuration has no [system] table");
  const system = table(raw, "[system]");
  const unknown = Object.keys(system).find((key) => !KEYS.includes(key));
  if (unknown) throw new SystemSettingsError(`[system] unknown key ${unknown}`);
  const path = system["path"] ?? DEFAULT_PATH;
  if (
    typeof path !== "string" ||
    path.split(":").some((dir) => !isAbsolute(dir))
  )
    throw new SystemSettingsError(
      "[system] path must list absolute directories",
    );
  const emergency = system["emergency_off_file"];
  return {
    targets: targetsOf(system["targets"]),
    home: absolute(system["home"], "home"),
    path,
    node: absolute(system["node"], "node", DEFAULT_NODE),
    timeoutSec: timeoutOf(system["timeout_sec"]),
    enabledPlugins: [
      ...strings(system["enabled_plugins"], "enabled_plugins"),
    ].sort(),
    ...(emergency !== undefined
      ? { emergencyOffFile: absolute(emergency, "emergency_off_file") }
      : {}),
    guards: guardsOf(system["guards"]),
  };
}

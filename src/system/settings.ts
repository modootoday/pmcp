import { isAbsolute } from "node:path";

export type SystemTarget = "claude" | "codex";

// Codex matches an allowed server by its command or URL; Claude by its name.
export interface SystemMcpServer {
  readonly name: string;
  readonly command?: string;
  readonly url?: string;
}

export interface SystemSettings {
  readonly targets: readonly SystemTarget[];
  // The agents' user's home: protected paths are under it and the hook runs with it as HOME.
  readonly home: string;
  readonly path: string;
  readonly node: string;
  readonly timeoutSec: number;
  readonly enabledPlugins: readonly string[];
  readonly emergencyOffFile?: string;
  // Present only when [system] names them; absent leaves the runtime unrestricted.
  readonly mcpServers?: readonly SystemMcpServer[];
  readonly knownMarketplaces?: readonly Readonly<Record<string, string>>[];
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
  "mcp_servers",
  "known_marketplaces",
  "guards",
];
const TARGETS: readonly SystemTarget[] = ["claude", "codex"];
const DEFAULT_PATH =
  "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
const DEFAULT_NODE = "/usr/bin/node";
const DEFAULT_TIMEOUT_SEC = 30;
// These values go unquoted into the hook command line, which the runtimes run with a shell.
const SHELL_SAFE = /^[A-Za-z0-9._/:+-]+$/u;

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
  if (!SHELL_SAFE.test(value))
    throw new SystemSettingsError(
      `[system] ${name} may hold only letters, digits and . _ / : + -`,
    );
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

function pathOf(value: unknown): string {
  if (value === undefined) return DEFAULT_PATH;
  const valid =
    typeof value === "string" &&
    SHELL_SAFE.test(value) &&
    value.split(":").every((dir) => isAbsolute(dir));
  if (!valid)
    throw new SystemSettingsError(
      "[system] path must list absolute directories",
    );
  return value as string;
}

function mcpServerOf(name: string, value: unknown): SystemMcpServer {
  const entry = table(value, `[system.mcp_servers.${name}]`);
  const unknown = Object.keys(entry).find(
    (key) => key !== "command" && key !== "url",
  );
  if (unknown)
    throw new SystemSettingsError(
      `[system.mcp_servers.${name}] unknown key ${unknown}`,
    );
  const command = entry["command"];
  const url = entry["url"];
  if (typeof command === "string" && url === undefined)
    return { name, command };
  if (typeof url === "string" && command === undefined) return { name, url };
  throw new SystemSettingsError(
    `[system.mcp_servers.${name}] needs exactly one of command or url, which Codex matches the server by`,
  );
}

function mcpServersOf(value: unknown): SystemMcpServer[] | undefined {
  if (value === undefined) return undefined;
  const servers = table(value, "[system.mcp_servers]");
  return Object.keys(servers)
    .sort()
    .map((name) => mcpServerOf(name, servers[name]));
}

// Passed to Claude as written: each entry is a marketplace source, such as source and repo.
function marketplacesOf(
  value: unknown,
): Readonly<Record<string, string>>[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value))
    throw new SystemSettingsError(
      "[system] known_marketplaces must be a list of tables",
    );
  return value.map((item, index) => {
    const entry = table(item, `[system] known_marketplaces[${index}]`);
    const strict = Object.values(entry).every(
      (field) => typeof field === "string",
    );
    if (!strict || typeof entry["source"] !== "string")
      throw new SystemSettingsError(
        `[system] known_marketplaces[${index}] needs a source and string fields only`,
      );
    const keys = Object.keys(entry).sort();
    return Object.fromEntries(keys.map((key) => [key, entry[key] as string]));
  });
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
  const emergency = system["emergency_off_file"];
  const mcpServers = mcpServersOf(system["mcp_servers"]);
  const knownMarketplaces = marketplacesOf(system["known_marketplaces"]);
  return {
    targets: targetsOf(system["targets"]),
    home: absolute(system["home"], "home"),
    path: pathOf(system["path"]),
    node: absolute(system["node"], "node", DEFAULT_NODE),
    timeoutSec: timeoutOf(system["timeout_sec"]),
    enabledPlugins: [
      ...strings(system["enabled_plugins"], "enabled_plugins"),
    ].sort(),
    ...(emergency !== undefined
      ? { emergencyOffFile: absolute(emergency, "emergency_off_file") }
      : {}),
    ...(mcpServers ? { mcpServers } : {}),
    ...(knownMarketplaces ? { knownMarketplaces } : {}),
    guards: guardsOf(system["guards"]),
  };
}

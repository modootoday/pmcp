import { existsSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

import { ConfigError, type ProjectConfig } from "../config.js";
import { readMcp } from "./mcp-spec.js";
import { readHooks, type HookSpecs, type ShellHookSpec } from "./hook-spec.js";
import {
  readMarketplaces,
  type DeclaredMarketplace,
} from "../marketplace/declared/index.js";
import type { UiSettings } from "../ui/claude/reader/index.js";
import { readUiClaude } from "./ui-claude.js";
import { readGitConfig } from "../git/config.js";
import { readPermissions, type PermissionSpec } from "./permissions.js";
import { readHost, type HostSpec } from "./host-spec.js";
import { readBudget, type BudgetSettings } from "./budget.js";
import { readBudgets } from "./budgets.js";
import type { RuleSource, RuleSources } from "./rule-sources.js";
import { envNames } from "../native/env-names.js";
import { TOOLS, type Tool } from "./tools.js";

export { TOOLS, type Tool };

export type Invocation = "any" | "user";

export interface ChosenMarketplace {
  readonly original: string | readonly string[];
  readonly chosen: string;
  readonly allTried: readonly string[];
  readonly found: boolean;
  readonly isAlternative: boolean;
}

export interface PackageRulesSpec {
  readonly file: string;

  readonly dir: string;

  readonly strip: readonly string[];
}

export interface McpServerSpec {
  readonly auth?: "native" | "pmcp";
  readonly mailbox?: boolean;
  readonly command?: string;
  readonly url?: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly envVars?: readonly string[];
  readonly envFrom?: Readonly<
    Record<string, { readonly file: string; readonly pointer: string }>
  >;
  readonly cwd?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly headerEnv?: Readonly<Record<string, string>>;
  readonly bearerTokenEnvVar?: string;
  readonly native?: Partial<Record<Tool, Readonly<Record<string, number>>>>;
  readonly targets?: readonly Tool[];

  readonly tools?: readonly string[];
}

export interface ProjectSpec {
  readonly hooks?: readonly ShellHookSpec[];
  readonly hookBundle?: HookSpecs["bundle"];
  readonly featureSources?: HookSpecs["sources"];
  // Configuration that still works but should move; printed by project and --check.
  readonly deprecations?: readonly string[];
  readonly root: string;
  readonly tools: ReadonlySet<Tool>;
  readonly skills: Readonly<Record<string, { invocation: Invocation }>>;
  readonly agents: Readonly<
    Record<string, Partial<Record<Tool, Record<string, unknown>>>>
  >;
  readonly packageRules: PackageRulesSpec | null;
  // [rules.sources]: documents a rule file may inline numbered rules from.
  readonly ruleSources?: RuleSources;
  readonly mcp: Readonly<Record<string, McpServerSpec>>;
  readonly marketplaces?: readonly DeclaredMarketplace[];
  readonly uiClaude?: UiSettings;
  readonly permissions?: PermissionSpec;
  readonly host?: HostSpec;
  // [harness]: env names a harness group created in this project passes by default.
  readonly harness?: { readonly env: readonly string[] };
  // [budget]: limits project --check enforces and status shows.
  readonly budget?: BudgetSettings;
  readonly chosenMarketplaces?: readonly ChosenMarketplace[];
}

export function hasMarketplaceJson(directory: string): boolean {
  if (!directory || !existsSync(directory)) return false;
  return [
    ".claude-plugin/marketplace.json",
    ".agents/plugins/marketplace.json",
    ".grok-plugin/marketplace.json",
    "marketplace.json",
  ].some((file) => existsSync(join(directory, file)));
}

export function resolveMarketplaceEntry(
  entry: string | readonly string[],
  rootDir: string,
  configPath?: string,
): ChosenMarketplace {
  if (typeof entry === "string") {
    const resolved = resolve(rootDir, entry);
    const found = hasMarketplaceJson(resolved);
    return {
      original: entry,
      chosen: resolved,
      allTried: [resolved],
      found,
      isAlternative: false,
    };
  }
  if (Array.isArray(entry)) {
    if (
      entry.length === 0 ||
      !entry.every((item) => typeof item === "string" && item.trim() !== "")
    ) {
      throw new ConfigError(
        configPath ?? rootDir,
        "[catalog] marketplaces must be a list of strings or string arrays",
      );
    }
    const resolvedAlts = entry.map((alt) => resolve(rootDir, alt));
    const match = resolvedAlts.find((alt) => hasMarketplaceJson(alt));
    if (match) {
      return {
        original: entry,
        chosen: match,
        allTried: resolvedAlts,
        found: true,
        isAlternative: true,
      };
    }
    return {
      original: entry,
      chosen: resolvedAlts.join(", "),
      allTried: resolvedAlts,
      found: false,
      isAlternative: true,
    };
  }
  throw new ConfigError(
    configPath ?? rootDir,
    "[catalog] marketplaces must be a list of strings or string arrays",
  );
}

const NAME = /^[a-z0-9][a-z0-9-]*$/u;

type Table = Record<string, unknown>;

function table(path: string, where: string, value: unknown): Table {
  if (value === undefined) return {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ConfigError(path, `${where} must be a table`);
  }
  return value as Table;
}

function strings(path: string, where: string, value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) {
    throw new ConfigError(path, `${where} must be a list of strings`);
  }
  return value;
}

function named(path: string, where: string, name: string): string {
  // Restrict names because they become both filenames and dotted lock keys.
  if (!NAME.test(name)) {
    throw new ConfigError(
      path,
      `${where} ${name}: use lowercase, digits and -`,
    );
  }
  return name;
}

function readHarness(
  path: string,
  raw: unknown,
): { env: string[] } | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw))
    throw new ConfigError(path, "[harness] must be a table");
  for (const key of Object.keys(raw))
    if (key !== "env")
      throw new ConfigError(path, `[harness] unknown key ${key}`);
  try {
    return {
      env: envNames((raw as Record<string, unknown>)["env"], "[harness] env"),
    };
  } catch (error) {
    throw new ConfigError(path, (error as Error).message);
  }
}

function readRuleSources(path: string, raw: unknown): RuleSources | undefined {
  if (raw === undefined) return undefined;
  const sources: Record<string, RuleSource> = {};
  for (const [key, value] of Object.entries(
    table(path, "[rules.sources]", raw),
  )) {
    const where = `[rules.sources.${JSON.stringify(key)}]`;
    const entry = table(path, where, value);
    for (const field of Object.keys(entry))
      if (field !== "path" && field !== "section")
        throw new ConfigError(path, `${where} unknown key ${field}`);
    const file = entry["path"];
    if (
      typeof file !== "string" ||
      file === "" ||
      isAbsolute(file) ||
      file.split(/[\\/]/u).includes("..")
    )
      throw new ConfigError(
        path,
        `${where} path must be a path inside the project`,
      );
    const section = entry["section"];
    if (typeof section !== "string" || section.trim() === "")
      throw new ConfigError(path, `${where} section is required`);
    if (key.includes("#"))
      throw new ConfigError(path, `${where} a source name cannot contain #`);
    sources[key] = { path: file, section };
  }
  return sources;
}

export function readSpec(config: ProjectConfig): ProjectSpec {
  const path = config.path;
  const raw = config.raw;

  const targets = table(path, "[targets]", raw["targets"]);
  const tools = new Set<Tool>();
  if (targets["tools"] !== undefined) {
    for (const tool of strings(path, "[targets] tools", targets["tools"])) {
      if (!(TOOLS as readonly string[]).includes(tool)) {
        throw new ConfigError(path, `[targets] unknown tool ${tool}`);
      }
      tools.add(tool as Tool);
    }
  }

  const skills: Record<string, { invocation: Invocation }> = {};
  for (const [name, value] of Object.entries(
    table(path, "[skills]", raw["skills"]),
  )) {
    const entry = table(path, `[skills.${name}]`, value);
    const invocation = entry["invocation"] ?? "any";
    if (invocation !== "any" && invocation !== "user") {
      throw new ConfigError(
        path,
        `[skills.${name}] invocation must be "any" or "user"`,
      );
    }
    skills[named(path, "[skills]", name)] = { invocation };
  }

  const agents: Record<string, Partial<Record<Tool, Table>>> = {};
  for (const [name, value] of Object.entries(
    table(path, "[agents]", raw["agents"]),
  )) {
    const perTool: Partial<Record<Tool, Table>> = {};
    for (const [tool, fields] of Object.entries(
      table(path, `[agents.${name}]`, value),
    )) {
      if (!(TOOLS as readonly string[]).includes(tool)) {
        throw new ConfigError(path, `[agents.${name}] unknown tool ${tool}`);
      }
      perTool[tool as Tool] = table(path, `[agents.${name}.${tool}]`, fields);
    }
    const codex = perTool.codex;
    if (codex?.["developer_instructions"] !== undefined)
      throw new ConfigError(
        path,
        `[agents.${name}.codex] developer_instructions comes from the body of .agents/agents/${name}/agent.md`,
      );
    const codexName = codex?.["name"];
    if (
      codexName !== undefined &&
      (typeof codexName !== "string" || !/^[a-z0-9_]+$/u.test(codexName))
    )
      throw new ConfigError(
        path,
        `[agents.${name}.codex] name must be lowercase letters, digits and underscores`,
      );
    if (
      codex?.["description"] !== undefined &&
      typeof codex["description"] !== "string"
    )
      throw new ConfigError(
        path,
        `[agents.${name}.codex] description must be a string`,
      );
    agents[named(path, "[agents]", name)] = perTool;
  }

  const rules = table(path, "[rules]", raw["rules"]);
  let packageRules: PackageRulesSpec | null = null;
  if (rules["packages"] !== undefined) {
    const pkg = table(path, "[rules.packages]", rules["packages"]);
    const file = pkg["file"];
    if (typeof file !== "string" || file === "") {
      throw new ConfigError(path, "[rules.packages] file is required");
    }
    const dir = pkg["dir"] ?? "pkg";
    if (typeof dir !== "string" || !NAME.test(dir) || dir === "pmcp") {
      throw new ConfigError(
        path,
        '[rules.packages] dir must be a plain name other than "pmcp"',
      );
    }
    const strip =
      pkg["strip"] === undefined
        ? []
        : strings(path, "[rules.packages] strip", pkg["strip"]);
    packageRules = { file, dir, strip };
  }
  const ruleSources = readRuleSources(path, rules["sources"]);

  const mcp = readMcp(path, raw["mcp"]);
  const hooks = readHooks(path, config.dir, raw, tools);
  const sessionHooks =
    hooks.bundle?.policy?.guards.some((g) => g.id === "sessions.registry") ??
    false;
  const rawMarketplaces = raw["marketplaces"];
  const catalogSection = raw["catalog"] as Record<string, unknown> | undefined;
  const catalogMarketplaces =
    catalogSection?.["marketplaces"] ?? config.catalog?.marketplaces;
  const entries: (string | readonly string[])[] = [];

  if (Array.isArray(rawMarketplaces)) {
    entries.push(...(rawMarketplaces as (string | readonly string[])[]));
  } else if (Array.isArray(catalogMarketplaces)) {
    entries.push(...(catalogMarketplaces as (string | readonly string[])[]));
  }

  const chosenMarketplaces = entries.map((entry) =>
    resolveMarketplaceEntry(entry, config.dir, path),
  );

  let declaredInput = rawMarketplaces;
  if (
    rawMarketplaces !== undefined &&
    rawMarketplaces !== null &&
    typeof rawMarketplaces === "object" &&
    !Array.isArray(rawMarketplaces)
  ) {
    const cloned: Record<string, unknown> = {};
    for (const [name, val] of Object.entries(
      rawMarketplaces as Record<string, unknown>,
    )) {
      if (val && typeof val === "object" && !Array.isArray(val)) {
        const entryObj = { ...(val as Record<string, unknown>) };
        const src = entryObj["source"];
        if (src && typeof src === "object" && !Array.isArray(src)) {
          const srcObj = { ...(src as Record<string, unknown>) };
          if (Array.isArray(srcObj["path"])) {
            const resolved = resolveMarketplaceEntry(
              srcObj["path"] as string[],
              config.dir,
              path,
            );
            srcObj["path"] = resolved.found
              ? resolved.chosen
              : resolved.allTried[0];
            chosenMarketplaces.push(resolved);
          }
          entryObj["source"] = srcObj;
        }
        cloned[name] = entryObj;
      } else {
        cloned[name] = val;
      }
    }
    declaredInput = cloned;
  } else if (Array.isArray(rawMarketplaces)) {
    declaredInput = undefined;
  }

  const marketplaces = readMarketplaces(declaredInput, config.dir, (m) => {
    throw new ConfigError(path, m);
  });
  const uiClaude = readUiClaude(
    path,
    raw["ui"],
    sessionHooks,
    readGitConfig(config)?.worktrees?.root ?? ".claude/worktrees",
  );
  const permissions = readPermissions(path, raw["permissions"]);
  const host = readHost(path, raw["host"]);
  const harness = readHarness(path, raw["harness"]);
  let budget: BudgetSettings | null;
  try {
    budget = readBudget(raw["budget"]);
    // Only validated: another checker judges them.
    readBudgets(raw["budgets"]);
  } catch (error) {
    throw new ConfigError(path, (error as Error).message);
  }

  return {
    root: config.dir,
    tools,
    skills,
    agents,
    packageRules,
    ...(ruleSources ? { ruleSources } : {}),
    mcp,
    ...(marketplaces.length > 0 ? { marketplaces } : {}),
    ...(chosenMarketplaces.length > 0 ? { chosenMarketplaces } : {}),
    ...(uiClaude ? { uiClaude } : {}),
    ...(permissions ? { permissions } : {}),
    ...(host ? { host } : {}),
    ...(harness ? { harness } : {}),
    ...(budget ? { budget } : {}),
    ...(hooks.legacy.length > 0 ? { hooks: hooks.legacy } : {}),
    ...(hooks.bundle ? { hookBundle: hooks.bundle } : {}),
    ...(hooks.deprecations.length > 0
      ? { deprecations: hooks.deprecations }
      : {}),
    featureSources: hooks.sources,
  };
}

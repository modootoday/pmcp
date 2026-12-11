import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { stringify } from "smol-toml";

import { renderFrontmatter, splitFrontmatter } from "./frontmatter.js";
import { mcpOutputs } from "./mcp.js";
import { hookOutputs } from "./hooks.js";
import { hostOutputs } from "./host.js";
import { jsonOutput, MARK, type Output } from "./outputs.js";
import {
  packageRuleOutputs,
  ProjectError,
  RULES_DIR,
} from "./package-rules.js";
import { inlineBlock } from "./rule-sources.js";
import type { ProjectSpec, Tool } from "./spec.js";
import { opencodeSkillOutputs } from "./adapters/opencode-skills.js";
import { mergeBlocks } from "./blocks.js";
import { marketplaceOutputs } from "./marketplaces.js";
import { permissionOutputs } from "./permissions.js";
import { uiClaudeOutputs } from "./ui-claude.js";

const AGENT_FIELDS: Partial<Record<Tool, readonly string[]>> = {
  claude: ["name", "description", "tools", "model", "effort"],
  gemini: ["name", "description"],
};

export const SETTINGS = ".claude/settings.json";

function listDirs(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

const tomlString = (value: unknown) =>
  JSON.stringify(typeof value === "string" ? value : String(value ?? ""));

export function skillNames(root: string): string[] {
  const dir = join(root, ".agents/skills");
  return listDirs(dir).filter((name) =>
    existsSync(join(dir, name, "SKILL.md")),
  );
}

export function agentNames(root: string): string[] {
  const dir = join(root, ".agents/agents");
  return listDirs(dir).filter((name) =>
    existsSync(join(dir, name, "agent.md")),
  );
}

function skillOutputs(spec: ProjectSpec): Output[] {
  const names = skillNames(spec.root);
  const outputs: Output[] = opencodeSkillOutputs(spec, names);
  for (const name of names) {
    const target = `../../.agents/skills/${name}`;
    // Grok reads .agents/skills itself, so it gets no links of its own.
    if (spec.tools.has("claude")) {
      outputs.push({ kind: "link", path: `.claude/skills/${name}`, target });
    }
    if (spec.skills[name]?.invocation !== "user") continue;
    if (spec.tools.has("claude")) {
      outputs.push(
        jsonOutput(SETTINGS, ["skillOverrides", name], "user-invocable-only"),
      );
    }
    if (spec.tools.has("codex")) {
      outputs.push({
        kind: "file",
        path: `.agents/skills/${name}/agents/openai.yaml`,
        content: `# ${MARK}\npolicy:\n  allow_implicit_invocation: false\n`,
      });
    }
  }
  return outputs;
}

function ruleOutputs(spec: ProjectSpec): Output[] {
  if (!spec.tools.has("claude")) return [];
  const dir = join(spec.root, ".agents/rules");
  if (!existsSync(dir)) return [];
  const outputs: Output[] = [];
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort()) {
    const rel = `.agents/rules/${file}`;
    const { meta, body } = splitFrontmatter(
      readFileSync(join(spec.root, rel), "utf8"),
    );
    const globs = [meta["globs"] ?? []]
      .flat()
      .filter((g): g is string => typeof g === "string" && g !== "");
    const head = globs.length > 0 ? renderFrontmatter({ paths: globs }) : "";
    const inline =
      meta["inline"] === undefined
        ? ""
        : `\n${inlineBlock(spec.root, spec.ruleSources ?? {}, rel, meta["inline"])}`;
    outputs.push({
      kind: "file",
      path: `${RULES_DIR}/pmcp/${file}`,
      content: `${head}\n<!-- ${MARK} from ${rel} -->\n${body}${inline}`,
    });
  }
  return outputs;
}

function agentOutputs(spec: ProjectSpec): Output[] {
  const outputs: Output[] = [];
  const codexNames = new Map<string, string>();
  for (const name of agentNames(spec.root)) {
    const rel = `.agents/agents/${name}/agent.md`;
    const { meta, body } = splitFrontmatter(
      readFileSync(join(spec.root, rel), "utf8"),
    );
    const overrides = spec.agents[name] ?? {};
    const note = `<!-- ${MARK} from ${rel} -->\n`;
    const pick = (tool: Tool) => {
      const merged: Record<string, unknown> = {
        ...meta,
        ...(overrides[tool] ?? {}),
      };
      const kept: Record<string, unknown> = {};
      for (const key of AGENT_FIELDS[tool] ?? []) {
        if (merged[key] !== undefined) kept[key] = merged[key];
      }
      return kept;
    };
    for (const tool of ["claude", "gemini"] as const) {
      if (!spec.tools.has(tool)) continue;
      outputs.push({
        kind: "file",
        path: `.${tool}/agents/${name}.md`,
        content: `${renderFrontmatter(pick(tool))}\n${note}${body}`,
      });
    }
    if (spec.tools.has("codex")) {
      const { name: _name, description, ...rest } = overrides.codex ?? {};
      const codex = codexAgentName(name, overrides.codex);
      const taken = codexNames.get(codex);
      if (taken !== undefined)
        throw new ProjectError(
          `agents ${taken} and ${name} are both ${codex} in Codex; set [agents.<name>.codex] name for one of them`,
        );
      codexNames.set(codex, name);
      // Codex's own keys (sandbox_mode, model, [mcp_servers.<id>], ...) pass through as
      // written; stringify puts scalars and arrays before tables.
      const extra = Object.keys(rest).length > 0 ? stringify(rest) : "";
      const toml = [
        `# ${MARK} from ${rel}`,
        `name = ${tomlString(codex)}`,
        `description = ${tomlString(description ?? meta["description"])}`,
        `developer_instructions = ${tomlString(body.trim())}`,
        ...(extra ? ["", extra.trimEnd()] : []),
        "",
      ].join("\n");
      outputs.push({
        kind: "file",
        path: `.codex/agents/${codex}.toml`,
        content: toml,
      });
    }
  }
  return outputs;
}

// Codex refuses a hyphen where it uses agent names, so a pmcp name's hyphens become
// underscores there, unless [agents.<name>.codex] name says otherwise.
export function codexAgentName(
  name: string,
  overrides: Readonly<Record<string, unknown>> | undefined,
): string {
  const set = overrides?.["name"];
  return typeof set === "string" ? set : name.replaceAll("-", "_");
}

export function plan(
  spec: ProjectSpec,
  owned: ReadonlyMap<string, string> = new Map(),
): Output[] {
  const outputs = [
    ...skillOutputs(spec),
    ...ruleOutputs(spec),
    ...agentOutputs(spec),
    ...mcpOutputs(spec),
    ...marketplaceOutputs(spec),
    ...hookOutputs(spec),
    ...hostOutputs(spec),
    ...uiClaudeOutputs(spec),
    ...permissionOutputs(spec),
  ];
  if (spec.packageRules && spec.tools.has("claude")) {
    outputs.push(...packageRuleOutputs(spec.root, spec.packageRules, owned));
  }
  return mergeBlocks(outputs);
}

export function censusDirs(spec: ProjectSpec): string[] {
  const dirs = [
    ".claude/skills",
    ".claude/agents",
    ".claude/commands",
    ".gemini/agents",
    ".codex/agents",
    // No longer written; still watched, since a skill placed there would shadow the
    // .agents/skills one of the same name in Grok.
    ".grok/skills",
    `${RULES_DIR}/pmcp`,
  ];
  if (spec.packageRules) dirs.push(`${RULES_DIR}/${spec.packageRules.dir}`);
  return dirs;
}

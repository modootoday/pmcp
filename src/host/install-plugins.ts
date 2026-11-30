import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { ArgumentError, one, type CommandContext } from "../cli/command.js";
import { publicMarketplaceRoot } from "../marketplace/builtin.js";
import { ptyBinary } from "../native/binary.js";

export const INSTALLABLE_HARNESSES = [
  "claude",
  "codex",
  "gemini",
  "agy",
  "grok",
  "opencode",
] as const;

export type InstallHarness = (typeof INSTALLABLE_HARNESSES)[number];

interface FileMapping {
  readonly source: string;
  readonly dest: string;
}

interface DirSpec {
  readonly kind: "dir";
  readonly target: string;
  readonly marker: string;
  readonly files: readonly FileMapping[];
}

interface FileSpec {
  readonly kind: "file";
  readonly target: string;
  readonly source: string;
}

type TargetSpec = DirSpec | FileSpec;

export interface InstallResult {
  readonly harness: InstallHarness;
  readonly target: string;
  readonly status: "created" | "updated" | "unchanged";
  readonly files: number;
}

export interface InstallSummary {
  readonly dryRun: boolean;
  readonly ptyBinary: string | null;
  readonly results: readonly InstallResult[];
}

const SHARED_FILES: readonly FileMapping[] = [
  "skills/pmcp-fleet/SKILL.md",
  "scripts/pmcp-hook-bridge.mjs",
  "LICENSE",
  "NOTICE",
].map((p) => ({ source: p, dest: p }));

const samePath = (p: string): FileMapping => ({ source: p, dest: p });

export function normalizeHarness(raw: string): InstallHarness | null {
  const lower = raw.trim().toLowerCase();
  if (lower === "antigravity" || lower === "agy") return "agy";
  if ((INSTALLABLE_HARNESSES as readonly string[]).includes(lower)) {
    return lower as InstallHarness;
  }
  return null;
}

export function runtimePluginTarget(
  home: string,
  harness: InstallHarness,
): TargetSpec {
  switch (harness) {
    case "claude":
      return {
        kind: "dir",
        target: join(home, ".claude", "plugins", "pmcp-runtime"),
        marker: ".claude-plugin/hooks.json",
        files: [
          samePath(".claude-plugin/plugin.json"),
          samePath(".claude-plugin/hooks.json"),
          ...SHARED_FILES,
        ],
      };
    case "codex":
      return {
        kind: "dir",
        target: join(home, ".codex", "plugins", "pmcp-runtime"),
        marker: ".codex-plugin/hooks.json",
        files: [
          samePath(".codex-plugin/plugin.json"),
          samePath(".codex-plugin/hooks.json"),
          ...SHARED_FILES,
        ],
      };
    case "gemini":
      return {
        kind: "dir",
        target: join(home, ".gemini", "extensions", "pmcp-runtime"),
        marker: "hooks/hooks.json",
        files: [
          samePath("gemini-extension.json"),
          { source: ".gemini-extension/hooks.json", dest: "hooks/hooks.json" },
          ...SHARED_FILES,
        ],
      };
    case "agy":
      return {
        kind: "dir",
        target: join(home, ".gemini", "config", "plugins", "pmcp-runtime"),
        marker: "hooks.json",
        files: [
          samePath("plugin.json"),
          samePath("hooks.json"),
          ...SHARED_FILES,
        ],
      };
    case "grok":
      return {
        kind: "dir",
        target: join(home, ".grok", "plugins", "pmcp-runtime"),
        marker: ".grok-plugin/hooks.json",
        files: [
          samePath(".grok-plugin/plugin.json"),
          samePath(".grok-plugin/hooks.json"),
          ...SHARED_FILES,
        ],
      };
    case "opencode":
      return {
        kind: "file",
        target: join(home, ".config", "opencode", "plugins", "pmcp-runtime.js"),
        source: "opencode/pmcp-runtime.js",
      };
  }
}

export function detectInstalledHarnesses(home: string): InstallHarness[] {
  const checks: readonly [InstallHarness, string][] = [
    ["claude", join(home, ".claude")],
    ["codex", join(home, ".codex")],
    ["gemini", join(home, ".gemini", "extensions")],
    ["agy", join(home, ".gemini", "config")],
    ["grok", join(home, ".grok")],
    ["opencode", join(home, ".config", "opencode")],
  ];
  return checks.filter(([, dir]) => existsSync(dir)).map(([id]) => id);
}

export function runtimePluginInstalled(home: string, tool: string): boolean {
  const harness = normalizeHarness(tool);
  if (!harness) return false;
  const spec = runtimePluginTarget(home, harness);
  if (spec.kind === "file") return existsSync(spec.target);
  return existsSync(join(spec.target, spec.marker));
}

export function parseHarnessesOption(
  raw: string | undefined,
  home: string,
): InstallHarness[] {
  if (raw === undefined) return detectInstalledHarnesses(home);
  if (raw.trim().toLowerCase() === "all") return [...INSTALLABLE_HARNESSES];
  const out: InstallHarness[] = [];
  for (const part of raw.split(",")) {
    if (!part.trim()) continue;
    const h = normalizeHarness(part);
    if (!h) {
      throw new ArgumentError(
        `unknown harness "${part.trim()}"; choose from ${INSTALLABLE_HARNESSES.join(", ")} or all`,
      );
    }
    if (!out.includes(h)) out.push(h);
  }
  if (out.length === 0) {
    throw new ArgumentError(
      `--harnesses requires at least one of ${INSTALLABLE_HARNESSES.join(", ")} or all`,
    );
  }
  return out;
}

function sameBytes(path: string, expected: Buffer): boolean {
  return existsSync(path) && readFileSync(path).equals(expected);
}

export function installRuntimePlugins(options: {
  readonly home: string;
  readonly sourceRoot?: string;
  readonly harnesses: readonly InstallHarness[];
  readonly dryRun?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
}): InstallSummary {
  const dryRun = options.dryRun === true;
  const sourceDir = join(
    options.sourceRoot ?? publicMarketplaceRoot(),
    "plugins",
    "pmcp-runtime",
  );
  if (!existsSync(sourceDir)) {
    throw new Error(`Bundled pmcp-runtime plugin missing at ${sourceDir}`);
  }
  const results: InstallResult[] = [];
  for (const harness of options.harnesses) {
    const spec = runtimePluginTarget(options.home, harness);
    if (spec.kind === "file") {
      const bytes = readFileSync(join(sourceDir, spec.source));
      const existed = existsSync(spec.target);
      const changed = !sameBytes(spec.target, bytes);
      if (changed && !dryRun) {
        mkdirSync(dirname(spec.target), { recursive: true });
        writeFileSync(spec.target, bytes);
      }
      results.push({
        harness,
        target: spec.target,
        status: !changed ? "unchanged" : existed ? "updated" : "created",
        files: 1,
      });
      continue;
    }

    const existed = existsSync(join(spec.target, spec.marker));
    let anyChanged = false;
    for (const mapping of spec.files) {
      const bytes = readFileSync(join(sourceDir, mapping.source));
      const dest = join(spec.target, mapping.dest);
      if (!sameBytes(dest, bytes)) {
        anyChanged = true;
        if (!dryRun) {
          mkdirSync(dirname(dest), { recursive: true });
          writeFileSync(dest, bytes);
        }
      }
    }
    results.push({
      harness,
      target: spec.target,
      status: !anyChanged ? "unchanged" : existed ? "updated" : "created",
      files: spec.files.length,
    });
  }
  return {
    dryRun,
    ptyBinary: ptyBinary(options.env ?? process.env),
    results,
  };
}

export function installPluginsCommand(context: CommandContext): number {
  const home = context.env["HOME"] ?? homedir();
  const harnesses = parseHarnessesOption(one(context.args, "harnesses"), home);
  const dryRun = context.args.flags.has("dry-run");
  const summary = installRuntimePlugins({
    home,
    harnesses,
    dryRun,
    env: context.env,
  });

  if (context.args.flags.has("json")) {
    context.ui.data(`${JSON.stringify(summary, null, 2)}\n`);
    return 0;
  }

  if (summary.results.length === 0) {
    context.ui.results.table([
      [
        "none",
        "No harness directories detected under HOME; pass --harnesses all or e.g. --harnesses claude,codex,agy",
      ],
    ]);
    return 0;
  }

  const labelOf = (status: InstallResult["status"]): string => {
    if (status === "unchanged") return "unchanged";
    if (!dryRun) return status;
    return status === "created" ? "would create" : "would update";
  };
  context.ui.results.table(
    summary.results.map((r) => [
      r.harness,
      `${labelOf(r.status)} (${r.files} file${r.files === 1 ? "" : "s"}) -> ${r.target}`,
    ]),
  );
  if (!summary.ptyBinary) {
    context.ui.warn(
      "pmcp-pty binary was not found on PATH; install pmcp-pty before hosting sessions.",
    );
  }
  return 0;
}

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// What the spawn form of pmcp-tui takes from a [tui.presets.<name>] table. A preset also sets
// up a workspace start, so a key the form does not use is left alone here.
export interface SpawnPreset {
  readonly name: string;
  readonly runtime?: string;
  readonly isolation?: string;
  readonly model?: string;
  readonly role?: string;
  readonly group?: string;
  readonly memoryMb?: number;
}

// The form's own runtime names, from any spelling a preset may use.
const RUNTIME: Readonly<Record<string, string>> = {
  agy: "agy",
  antigravity: "agy",
  claude: "claude",
  "claude-code": "claude",
  codex: "codex",
  "codex-cli": "codex",
  gemini: "gemini",
  "gemini-cli": "gemini",
  shell: "shell",
};
const ISOLATIONS = new Set(["worktree", "existing", "scratch"]);
const ROLES = new Set(["worker", "verifier", "orchestrator"]);

function table(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return undefined;
  return value as Record<string, unknown>;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function among(value: unknown, known: ReadonlySet<string>): string | undefined {
  const word = text(value);
  return word !== undefined && known.has(word) ? word : undefined;
}

export function spawnPresets(tui: unknown): SpawnPreset[] {
  const presets = table(table(tui)?.["presets"]);
  if (!presets) return [];
  const out: SpawnPreset[] = [];
  for (const [name, value] of Object.entries(presets)) {
    const entry = table(value);
    if (!entry) continue;
    const runtime = RUNTIME[text(entry["runtime"]) ?? ""];
    const isolation = among(entry["isolation"], ISOLATIONS);
    const model = text(entry["model"]);
    const role = among(entry["role"], ROLES);
    const group = text(entry["group"]);
    const memory = entry["desk_memory_mb"];
    out.push({
      name,
      ...(runtime ? { runtime } : {}),
      ...(isolation ? { isolation } : {}),
      ...(model ? { model } : {}),
      ...(role ? { role } : {}),
      ...(group ? { group } : {}),
      ...(typeof memory === "number" && Number.isSafeInteger(memory)
        ? { memoryMb: memory }
        : {}),
    });
  }
  return out;
}

/** The arguments that tell pmcp-tui where the project is and which presets it declares. */
export function spawnArguments(projectRoot: string, tui: unknown): string[] {
  const presets = spawnPresets(tui);
  if (presets.length === 0) return ["--project-root", projectRoot];
  const file = join(mkdtempSync(join(tmpdir(), "pmcp-tui-")), "presets.json");
  writeFileSync(file, JSON.stringify(presets), { mode: 0o600 });
  return ["--project-root", projectRoot, "--spawn-presets", file];
}

/** Removes the presets file those arguments named, once pmcp-tui has exited. */
export function dropSpawnArguments(args: readonly string[]): void {
  const at = args.indexOf("--spawn-presets");
  const file = at < 0 ? undefined : args[at + 1];
  if (file) rmSync(dirname(file), { recursive: true, force: true });
}

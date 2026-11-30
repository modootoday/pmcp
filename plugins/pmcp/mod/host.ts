import { noteOf, parseUiSettings, UI_SETTINGS_FILE } from "./reader/index";
import type { UiSettings } from "./reader/index";

const PAUSE_FILE = "pause.json";
const CLI_TIMEOUT_MS = 10_000;

// The project's own install first, so the mod asks the pmcp that projected its hooks.
export async function resolveCli($: any, root: string): Promise<string> {
  const local = `${root}/node_modules/.bin/pmcp`;
  return (await $.fs.exists(local)) ? local : "pmcp";
}

const NOTE_TIMEOUT_MS = 1000;

// The project's own line for the band. Any failure or a slow command reads as no line.
export async function readNote(
  $: any,
  root: string,
  command: readonly string[] | undefined,
): Promise<string> {
  if (!command) return "";
  const run = await $.process
    .run([...command], { cwd: root, timeoutMs: NOTE_TIMEOUT_MS })
    .catch(() => null);
  return run !== null && run.exitCode === 0 ? noteOf(String(run.stdout)) : "";
}

export type CliAnswer = { ok: boolean; stdout: string; stderr: string };

export async function runCli(
  $: any,
  cli: string,
  root: string,
  args: readonly string[],
): Promise<CliAnswer> {
  const run = await $.process
    .run([cli, ...args], { cwd: root, timeoutMs: CLI_TIMEOUT_MS })
    .catch(() => null);
  return {
    ok: run !== null && run.exitCode === 0,
    stdout: String(run?.stdout ?? ""),
    stderr: String(run?.stderr ?? ""),
  };
}

// Ask the projected hook for state location so mod and hook readers cannot diverge.
export async function resolveStateDir(
  $: any,
  root: string,
  settings: UiSettings,
): Promise<string> {
  if (settings.stateDir) return settings.stateDir;
  const hook = `${root}/.agents/pmcp-hooks/hook.mjs`;
  if (!(await $.fs.exists(hook))) return "";
  const run = await $.process
    .run(["node", hook, "--state-dir"])
    .catch(() => null);
  if (!run || run.exitCode !== 0) return "";
  return String(run.stdout).trim();
}

// The pause the hooks read ([sessions] pause_file); a hook too old to answer keeps the state dir's.
export async function resolvePauseFile(
  $: any,
  root: string,
  stateDir: string,
): Promise<string> {
  const fallback = `${stateDir}/${PAUSE_FILE}`;
  const hook = `${root}/.agents/pmcp-hooks/hook.mjs`;
  if (!(await $.fs.exists(hook))) return fallback;
  const run = await $.process
    .run(["node", hook, "--pause-file"])
    .catch(() => null);
  const answer = run && run.exitCode === 0 ? String(run.stdout).trim() : "";
  return answer.startsWith("/") ? answer : fallback;
}

export async function findSettings(
  $: any,
  cwd: string,
): Promise<{ root: string; settings: UiSettings } | null> {
  let directory = cwd.replace(/\/+$/, "");
  while (directory) {
    const path = `${directory}/${UI_SETTINGS_FILE}`;
    if (await $.fs.exists(path)) {
      const source = String(await $.fs.read(path).catch(() => ""));
      const settings = parseUiSettings(source, directory);
      return settings ? { root: directory, settings } : null;
    }
    directory = directory.replace(/\/[^/]*$/, "");
  }
  return null;
}

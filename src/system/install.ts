import {
  chmodSync,
  chownSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import {
  planInstall,
  SystemInstallError,
  type InstallOptions,
  type InstallPlan,
} from "./install-plan.js";
import { manifestText, sha256 } from "./manifest.js";
import { SYSTEM_MANIFEST, SYSTEM_PENDING, under } from "./paths.js";

export { planInstall, SystemInstallError };
export type { InstallOptions, InstallPlan };

export interface InstallResult {
  readonly digest: string;
  readonly diff: readonly string[];
  readonly written: readonly string[];
  readonly removed: readonly string[];
  readonly unchanged: readonly string[];
}

const FILE_MODE = 0o644;
const DIR_MODE = 0o755;
const STAGED = /\.pmcp-\d+\.tmp$/u;

function ownDirectory(dir: string, options: InstallOptions): void {
  mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  chownSync(dir, options.owner.uid, options.owner.gid);
  chmodSync(dir, DIR_MODE);
}

// Every directory from /etc/<tier dir> down to the file's own, never /etc itself.
function tierDirectories(path: string): string[] {
  const dirs: string[] = [];
  for (
    let dir = dirname(path);
    dir !== "/etc" && dir !== "/";
    dir = dirname(dir)
  )
    dirs.unshift(dir);
  return dirs;
}

function stage(
  target: string,
  content: Buffer,
  options: InstallOptions,
): string {
  const temporary = `${target}.pmcp-${process.pid}.tmp`;
  writeFileSync(temporary, content, { mode: FILE_MODE, flag: "wx" });
  chownSync(temporary, options.owner.uid, options.owner.gid);
  chmodSync(temporary, FILE_MODE);
  return temporary;
}

function place(target: string, content: Buffer, options: InstallOptions) {
  renameSync(stage(target, content, options), target);
}

// Staged files an install killed before its renames left behind.
function clearStaged(dirs: Iterable<string>): void {
  for (const dir of dirs)
    for (const name of readdirSync(dir))
      if (STAGED.test(name)) rmSync(join(dir, name), { force: true });
}

function resultOf(plan: InstallPlan): InstallResult {
  return {
    digest: plan.digest,
    diff: plan.diff,
    written: plan.changed.map((file) => file.path),
    removed: plan.removed,
    unchanged: plan.files
      .filter((file) => !plan.changed.includes(file))
      .map((file) => file.path),
  };
}

// Writes what the plan says. The pending manifest goes first, so an install stopped between
// renames is recognised and finished by the next one; the manifest goes last.
export function applyInstall(
  plan: InstallPlan,
  options: InstallOptions,
): InstallResult {
  if (plan.refused.length > 0)
    throw new SystemInstallError(
      `nothing was written:\n  ${plan.refused.join("\n  ")}`,
    );
  const result = resultOf(plan);
  if (options.dryRun) return result;
  const dirs = [
    ...new Set(
      [SYSTEM_MANIFEST, ...plan.files.map((file) => file.path)].flatMap(
        tierDirectories,
      ),
    ),
  ].sort();
  for (const dir of dirs) ownDirectory(under(options.root, dir), options);
  clearStaged(dirs.map((dir) => under(options.root, dir)));
  const manifest = manifestText(
    Object.fromEntries(
      plan.files.map((file) => [file.path, sha256(file.content)]),
    ),
  );
  place(under(options.root, SYSTEM_PENDING), Buffer.from(manifest), options);
  // Every file is staged beside its target before any is renamed, so a failure while staging
  // leaves the installed files as they were.
  const staged: [string, string][] = [];
  try {
    for (const file of plan.changed) {
      const target = under(options.root, file.path);
      staged.push([stage(target, file.content, options), target]);
    }
  } catch (error) {
    for (const [temporary] of staged) rmSync(temporary, { force: true });
    throw error;
  }
  for (const [temporary, target] of staged) renameSync(temporary, target);
  for (const path of result.unchanged) {
    const target = under(options.root, path);
    chownSync(target, options.owner.uid, options.owner.gid);
    chmodSync(target, FILE_MODE);
  }
  for (const path of plan.removed) rmSync(under(options.root, path));
  place(under(options.root, SYSTEM_MANIFEST), Buffer.from(manifest), options);
  rmSync(under(options.root, SYSTEM_PENDING), { force: true });
  return result;
}

export function installSystem(options: InstallOptions): InstallResult {
  return applyInstall(planInstall(options), options);
}

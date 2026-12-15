import {
  chmodSync,
  chownSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

import { lineDiff } from "./diff.js";
import { manifestText, readManifest, sha256 } from "./manifest.js";
import {
  RENDERED_FILES,
  SYSTEM_HOOK,
  SYSTEM_MANIFEST,
  SYSTEM_POLICY,
  under,
} from "./paths.js";

export class SystemInstallError extends Error {}

export interface InstallOptions {
  // The directory pmcp system render wrote.
  readonly source: string;
  // The host's root: / for a real install, a scratch directory in tests or an image build.
  readonly root: string;
  // The effective uid of the running process; only root may install.
  readonly uid: number;
  // Who owns what install writes: root:root on a host.
  readonly owner: { readonly uid: number; readonly gid: number };
  readonly dryRun: boolean;
}

export interface InstallResult {
  readonly diff: readonly string[];
  readonly written: readonly string[];
  readonly removed: readonly string[];
  readonly unchanged: readonly string[];
}

interface Planned {
  readonly path: string;
  readonly content: Buffer;
  readonly current: Buffer | null;
}

const FILE_MODE = 0o644;
const DIR_MODE = 0o755;

// A symlink or a directory where a file belongs is refused: following it would write elsewhere.
function currentBytes(target: string): Buffer | null | "not a file" {
  let info;
  try {
    info = lstatSync(target);
  } catch {
    return null;
  }
  if (!info.isFile()) return "not a file";
  return readFileSync(target);
}

function sourceFiles(source: string): string[] {
  const found = RENDERED_FILES.filter((path) =>
    existsSync(under(source, path)),
  );
  if (!found.includes(SYSTEM_POLICY) || !found.includes(SYSTEM_HOOK))
    throw new SystemInstallError(
      `${source} is not a pmcp system render; run pmcp system render --out ${source}`,
    );
  return found;
}

function describe(
  path: string,
  current: Buffer | null,
  content: Buffer,
): string[] {
  if (path !== SYSTEM_HOOK)
    return lineDiff(
      path,
      current === null ? null : current.toString("utf8"),
      content.toString("utf8"),
    );
  if (current !== null && current.equals(content)) return [];
  const before = current === null ? "absent" : sha256(current);
  return [`~ ${path} sha256 ${before} -> ${sha256(content)}`];
}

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

export function installSystem(options: InstallOptions): InstallResult {
  if (options.uid !== 0)
    throw new SystemInstallError(
      "pmcp system install writes root-owned files under /etc; run it as root (sudo pmcp system install <dir>)",
    );
  const paths = sourceFiles(options.source);
  const owned = readManifest(options.root)?.files ?? {};
  const refused: string[] = [];
  const planned: Planned[] = [];
  for (const path of paths) {
    const content = readFileSync(under(options.source, path));
    const current = currentBytes(under(options.root, path));
    if (current === "not a file") {
      refused.push(`${path} is not a regular file`);
      continue;
    }
    const ours =
      current === null ||
      current.equals(content) ||
      owned[path] === sha256(current);
    if (!ours) refused.push(`${path} was not written by pmcp system install`);
    planned.push({ path, content, current });
  }
  const removed: string[] = [];
  for (const [path, sha] of Object.entries(owned)) {
    if (paths.includes(path)) continue;
    const current = currentBytes(under(options.root, path));
    if (current === null) continue;
    if (current === "not a file" || sha256(current) !== sha)
      refused.push(`${path} changed since pmcp system install wrote it`);
    else removed.push(path);
  }
  if (refused.length > 0)
    throw new SystemInstallError(
      `nothing was written:\n  ${refused.join("\n  ")}`,
    );
  const diff = [
    ...planned.flatMap((file) =>
      describe(file.path, file.current, file.content),
    ),
    ...removed.map((path) => `- ${path} removed`),
  ];
  const changed = planned.filter(
    (file) => file.current === null || !file.current.equals(file.content),
  );
  const unchanged = planned
    .filter((file) => !changed.includes(file))
    .map((file) => file.path);
  const result = {
    diff,
    written: changed.map((file) => file.path),
    removed,
    unchanged,
  };
  if (options.dryRun) return result;
  const dirs = new Set(
    [SYSTEM_MANIFEST, ...paths].flatMap((path) => tierDirectories(path)),
  );
  for (const dir of [...dirs].sort())
    ownDirectory(under(options.root, dir), options);
  // Every file is staged beside its target before any is renamed, so a failure while staging
  // leaves the installed tier as it was.
  const staged: [string, string][] = [];
  try {
    for (const file of changed) {
      const target = under(options.root, file.path);
      staged.push([stage(target, file.content, options), target]);
    }
  } catch (error) {
    for (const [temporary] of staged) rmSync(temporary, { force: true });
    throw error;
  }
  for (const [temporary, target] of staged) renameSync(temporary, target);
  for (const path of unchanged) {
    const target = under(options.root, path);
    chownSync(target, options.owner.uid, options.owner.gid);
    chmodSync(target, FILE_MODE);
  }
  for (const path of removed) rmSync(under(options.root, path));
  const manifest = Object.fromEntries(
    planned.map((file) => [file.path, sha256(file.content)]),
  );
  const target = under(options.root, SYSTEM_MANIFEST);
  renameSync(
    stage(target, Buffer.from(manifestText(manifest)), options),
    target,
  );
  return result;
}

import { existsSync, lstatSync, readFileSync } from "node:fs";

import type { CompiledPolicy } from "../hooks/compiled.js";
import { lineDiff } from "./diff.js";
import { readManifest, readPending, renderDigest, sha256 } from "./manifest.js";
import { nodeProblem } from "./node-owner.js";
import { RENDERED_FILES, SYSTEM_HOOK, SYSTEM_POLICY, under } from "./paths.js";

export class SystemInstallError extends Error {}

export interface InstallOptions {
  // The directory pmcp system render wrote.
  readonly source: string;
  // The host's root: / for a real install, a scratch directory in tests or an image build.
  readonly root: string;
  // The effective uid of the running process; only root may install.
  readonly uid: number;
  // Who owns what install writes and the node the hook runs with: root:root on a host.
  readonly owner: { readonly uid: number; readonly gid: number };
  // The render digest the operator reviewed; required unless a dry run.
  readonly expect?: string;
  readonly dryRun: boolean;
}

export interface PlannedFile {
  readonly path: string;
  readonly content: Buffer;
  readonly current: Buffer | null;
}

export interface InstallPlan {
  readonly digest: string;
  readonly diff: readonly string[];
  readonly files: readonly PlannedFile[];
  readonly changed: readonly PlannedFile[];
  readonly removed: readonly string[];
  // An earlier install stopped between its first rename and its manifest.
  readonly resumed: boolean;
  // Why install must not write; empty when it may.
  readonly refused: readonly string[];
}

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

function describe(file: PlannedFile): string[] {
  const { path, current, content } = file;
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

function nodeOf(policy: Buffer): string {
  const parsed = JSON.parse(policy.toString("utf8")) as CompiledPolicy;
  const node = parsed.system?.node;
  if (typeof node !== "string")
    throw new SystemInstallError(
      `${SYSTEM_POLICY} in the render names no node; render it again`,
    );
  return node;
}

function digestProblem(options: InstallOptions, digest: string): string[] {
  if (options.dryRun) return [];
  if (options.expect === undefined)
    return [
      `pass --expect ${digest} after reviewing this render (pmcp system render prints it)`,
    ];
  if (options.expect !== digest)
    return [
      `the render's digest is ${digest}, not the expected ${options.expect}`,
    ];
  return [];
}

// What install would do, read without changing anything. A file is pmcp's when its bytes are
// the new ones or match the manifest of the last finished or the unfinished install.
export function planInstall(options: InstallOptions): InstallPlan {
  const paths = sourceFiles(options.source);
  const pending = readPending(options.root);
  const known = [readManifest(options.root)?.files ?? {}, pending?.files ?? {}];
  const ours = (path: string, bytes: Buffer) =>
    known.some((files) => files[path] === sha256(bytes));
  const refused: string[] = [];
  if (options.uid !== 0)
    refused.push(
      "pmcp system install writes root-owned files under /etc; run it as root",
    );
  const files: PlannedFile[] = [];
  for (const path of paths) {
    const content = readFileSync(under(options.source, path));
    const current = currentBytes(under(options.root, path));
    if (current === "not a file") {
      refused.push(`${path} is not a regular file`);
      continue;
    }
    const mine = current === null || current.equals(content);
    if (!mine && !ours(path, current))
      refused.push(`${path} was not written by pmcp system install`);
    files.push({ path, content, current });
  }
  const removed: string[] = [];
  for (const path of new Set(known.flatMap((entry) => Object.keys(entry)))) {
    if (paths.includes(path)) continue;
    const current = currentBytes(under(options.root, path));
    if (current === null) continue;
    if (current === "not a file" || !ours(path, current))
      refused.push(`${path} changed since pmcp system install wrote it`);
    else removed.push(path);
  }
  const policy = files.find((file) => file.path === SYSTEM_POLICY);
  const problem = policy
    ? nodeProblem(options.root, nodeOf(policy.content), options.owner.uid)
    : null;
  if (problem) refused.push(problem);
  const digest = renderDigest(
    Object.fromEntries(files.map((file) => [file.path, sha256(file.content)])),
  );
  refused.push(...digestProblem(options, digest));
  const changed = files.filter(
    (file) => file.current === null || !file.current.equals(file.content),
  );
  const resumed = pending !== null;
  const diff = [
    ...(resumed
      ? ["! an earlier install stopped part way; this one finishes it"]
      : []),
    ...files.flatMap(describe),
    ...removed.map((path) => `- ${path} removed`),
  ];
  return { digest, diff, files, changed, removed, resumed, refused };
}

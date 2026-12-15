import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { claudeManaged } from "./claude-managed.js";
import { codexRequirements } from "./codex-requirements.js";
import {
  CLAUDE_MANAGED,
  CODEX_REQUIREMENTS,
  RENDERED_FILES,
  SYSTEM_HOOK,
  SYSTEM_POLICY,
  under,
} from "./paths.js";
import { compileFloor } from "./policy.js";
import type { SystemSettings } from "./settings.js";

export class SystemRenderError extends Error {}

export interface RenderedFile {
  // Absolute path on the host, such as /etc/pmcp/policy.json.
  readonly path: string;
  readonly content: string;
}

// The bundled system hook: beside this module once published, in dist/ when run from source.
function hookSource(): string {
  const published = fileURLToPath(new URL("./system-hook.js", import.meta.url));
  const sourceBuild = fileURLToPath(
    new URL("../../dist/system-hook.js", import.meta.url),
  );
  const file = existsSync(published) ? published : sourceBuild;
  if (!existsSync(file))
    throw new SystemRenderError("Build pmcp before rendering the system tier");
  return readFileSync(file, "utf8");
}

export function renderSystem(settings: SystemSettings): RenderedFile[] {
  const policy = compileFloor(settings);
  const files: RenderedFile[] = [
    { path: SYSTEM_POLICY, content: `${JSON.stringify(policy, null, 2)}\n` },
    { path: SYSTEM_HOOK, content: hookSource() },
  ];
  if (settings.targets.includes("claude"))
    files.push({ path: CLAUDE_MANAGED, content: claudeManaged(settings) });
  if (settings.targets.includes("codex"))
    files.push({
      path: CODEX_REQUIREMENTS,
      content: codexRequirements(settings),
    });
  return files;
}

// Writes only under out, mirroring each absolute path; nothing on the host changes. A file an
// earlier render left for a target no longer listed is removed, so install cannot pick it up.
export function writeRendered(
  out: string,
  files: readonly RenderedFile[],
): string[] {
  const kept = new Set(files.map((file) => file.path));
  for (const path of RENDERED_FILES)
    if (!kept.has(path)) rmSync(under(out, path), { force: true });
  return files.map((file) => {
    const target = under(out, file.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.content);
    return target;
  });
}

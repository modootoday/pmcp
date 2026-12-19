import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { TestContext } from "vitest";

import {
  installSystem,
  planInstall,
  renderSystem,
  writeRendered,
  type InstallOptions,
} from "../../src/system/index.js";
import { readSystemSettings } from "../../src/system/settings.js";

export const SELF = { uid: process.getuid!(), gid: process.getgid!() };

// A scratch host root holding the node the floor names, owned by the test's own user.
export function scratchHost(t: TestContext, raw: Record<string, unknown>) {
  const base = mkdtempSync(join(tmpdir(), "pmcp-system-"));
  t.onTestFinished(() => rmSync(base, { recursive: true, force: true }));
  const source = join(base, "render");
  const root = join(base, "root");
  mkdirSync(join(root, "usr/bin"), { recursive: true });
  for (const dir of [root, join(root, "usr"), join(root, "usr/bin")])
    chmodSync(dir, 0o755);
  writeFileSync(join(root, "usr/bin/node"), "", { mode: 0o755 });
  chmodSync(join(root, "usr/bin/node"), 0o755);
  const render = (settings: Record<string, unknown> = raw) =>
    writeRendered(source, renderSystem(readSystemSettings(settings)));
  render();
  const options = (more: Partial<InstallOptions> = {}): InstallOptions => ({
    source,
    root,
    uid: 0,
    owner: SELF,
    dryRun: false,
    ...more,
  });
  const digest = () => planInstall(options({ dryRun: true })).digest;
  const install = (more: Partial<InstallOptions> = {}) =>
    installSystem(options({ expect: digest(), ...more }));
  return { base, source, root, render, digest, options, install };
}

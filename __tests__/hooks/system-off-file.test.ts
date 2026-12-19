import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, type TestContext } from "vitest";

import { pinEnvironment } from "../../src/hooks/system-entry/environment.js";
import { trustedOffFile } from "../../src/hooks/system-entry/off-file.js";

const SELF = process.getuid!();

function dir(t: TestContext): string {
  const base = mkdtempSync(join(tmpdir(), "pmcp-off-"));
  t.onTestFinished(() => rmSync(base, { recursive: true, force: true }));
  const off = join(base, "off");
  mkdirSync(off, { mode: 0o755 });
  chmodSync(off, 0o755);
  return off;
}

describe("the system emergency switch", () => {
  it("counts when the file and its directory are the owner's and no one else can write", (t) => {
    const off = dir(t);
    writeFileSync(join(off, "flag"), "", { mode: 0o644 });
    expect(trustedOffFile(join(off, "flag"), SELF)).toBe(true);
    expect(trustedOffFile(join(off, "absent"), SELF)).toBe(true);
  });

  it("does not count when another user owns it", (t) => {
    const off = dir(t);
    writeFileSync(join(off, "flag"), "");
    expect(trustedOffFile(join(off, "flag"), SELF + 1)).toBe(false);
  });

  it("does not count when the file or its directory is writable by group or others", (t) => {
    const off = dir(t);
    writeFileSync(join(off, "flag"), "");
    chmodSync(join(off, "flag"), 0o664);
    expect(trustedOffFile(join(off, "flag"), SELF)).toBe(false);
    chmodSync(join(off, "flag"), 0o644);
    chmodSync(off, 0o777);
    expect(trustedOffFile(join(off, "flag"), SELF)).toBe(false);
  });

  it("does not count a symlink", (t) => {
    const off = dir(t);
    writeFileSync(join(off, "real"), "");
    symlinkSync(join(off, "real"), join(off, "flag"));
    expect(trustedOffFile(join(off, "flag"), SELF)).toBe(false);
  });
});

describe("the system hook environment", () => {
  it("keeps only the floor's variables", () => {
    const env: NodeJS.ProcessEnv = {
      OPENSSL_CONF: "/tmp/evil.cnf",
      PATH: "/rec/home/agent/bin",
      HOME: "/elsewhere",
    };
    pinEnvironment(env, { HOME: "/rec/home/agent", PATH: "/usr/bin:/bin" });
    expect(env).toEqual({ HOME: "/rec/home/agent", PATH: "/usr/bin:/bin" });
  });
});

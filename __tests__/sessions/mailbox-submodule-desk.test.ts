import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { outerCheckoutOf } from "../../src/sessions/checkout.js";
import {
  addressedTo,
  ackKeyOf,
  deskAlias,
  mailWorktree,
} from "../../src/sessions/mailbox/select.js";
import type { Message } from "../../src/sessions/types.js";

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

// repo/.claude/worktrees/sol is a linked worktree; packages/tool inside it is a submodule.
function deskWithSubmodule() {
  const base = mkdtempSync(join(tmpdir(), "pmcp-desk-sub-"));
  dirs.push(base);
  const main = join(base, "repo");
  const desk = join(main, ".claude", "worktrees", "sol");
  const deskGit = join(main, ".git", "worktrees", "sol");
  const sub = join(desk, "packages", "tool");
  const subGit = join(deskGit, "modules", "packages", "tool");
  mkdirSync(subGit, { recursive: true });
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(main, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(deskGit, "commondir"), "../..\n");
  writeFileSync(join(deskGit, "HEAD"), "ref: refs/heads/worktree-sol\n");
  writeFileSync(join(desk, ".git"), `gitdir: ${deskGit}\n`);
  writeFileSync(join(subGit, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(sub, ".git"), `gitdir: ${subGit}\n`);
  return { desk, sub };
}

const toSol: Message = {
  id: "1796369493985-e967eed5",
  from: { alias: "tweak" },
  to: ["alias:sol"],
  body: "hi",
  createdAt: "2026-12-04T00:00:00.000Z",
  expiresAt: "2026-12-05T00:00:00.000Z",
  once: false,
};

describe("a session whose cwd is inside a submodule of its desk", () => {
  it("is still the desk's session for mail", () => {
    const { desk, sub } = deskWithSubmodule();
    expect(outerCheckoutOf(sub)?.root).toBe(desk);
    expect(mailWorktree(sub)).toBe(desk);
    expect(deskAlias(sub)).toBe("sol");
    const recipient = {
      key: "7c3c23b9",
      session: "7c3c23b9",
      worktree: mailWorktree(sub),
    };
    expect(addressedTo(toSol, recipient)).toBe(true);
    expect(ackKeyOf(recipient)).toBe("@sol");
  });

  it("leaves a checkout that is no submodule as it is", () => {
    const { desk } = deskWithSubmodule();
    expect(mailWorktree(desk)).toBe(desk);
    expect(mailWorktree(undefined)).toBeUndefined();
  });
});

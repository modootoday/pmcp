import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { claudeDesk } from "../../src/harness/continuity/claude-desk.js";
import { historyLaunch } from "../../src/harness/continuity/open-history.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "pmcp-claude-desk-")));
const identity = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};

function git(cwd: string, ...args: string[]) {
  execFileSync("git", args, { cwd, env: identity, stdio: "ignore" });
}

git(root, "init", "-q", "-b", "main");
writeFileSync(join(root, "a.txt"), "a\n");
git(root, "add", "a.txt");
git(root, "commit", "-q", "-m", "first");
const inside = join(root, ".claude", "worktrees", "one");
const outside = join(root, "desks", "two");
mkdirSync(join(root, ".claude", "worktrees"), { recursive: true });
git(root, "worktree", "add", "-q", "-b", "desk/one", inside, "main");
git(root, "worktree", "add", "-q", "-b", "desk/two", outside, "main");

function archiveFor(worktree: string, name: string): string {
  const file = join(root, `${name}.jsonl`);
  writeFileSync(file, `${JSON.stringify({ version: 1, worktree })}\n`, {
    mode: 0o600,
  });
  return file;
}

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("a history launch into a Claude Code desk", () => {
  it("names only a linked worktree under the project's .claude/worktrees", () => {
    expect(claudeDesk(inside)).toEqual({ projectRoot: root, alias: "one" });
    expect(claudeDesk(outside)).toBeNull();
    expect(claudeDesk(root)).toBeNull();
  });

  it("starts claude in the project root and enters the desk by name", async () => {
    const archive = archiveFor(inside, "one");
    const launch = await historyLaunch("claude", archive);
    expect(launch.cwd).toBe(root);
    expect(launch).toMatchObject({ deskName: "one" });
    expect(launch.args.slice(0, 4)).toEqual(["-n", "one", "-w", "one"]);
    expect(launch.args.at(-1)).toContain(archive);
  });

  it("starts claude inside a desk kept anywhere else, and other runtimes inside any desk", async () => {
    const elsewhere = await historyLaunch("claude", archiveFor(outside, "two"));
    expect(elsewhere.cwd).toBe(outside);
    expect(elsewhere).not.toHaveProperty("deskName");
    expect(elsewhere.args).toHaveLength(1);
    const codex = await historyLaunch("codex", archiveFor(inside, "three"));
    expect(codex.cwd).toBe(inside);
    expect(codex.args).toHaveLength(1);
  });
});

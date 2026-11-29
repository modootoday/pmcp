import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { previewText } from "../../../src/hooks/policies/external.js";
import { RUNTIMES } from "../../../src/hooks/runtimes/index.js";
import { compiled, decide, fixture, guard, scratchStore } from "../helpers.js";

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

function fakeWorktree(): { main: string; desk: string } {
  const base = mkdtempSync(join(tmpdir(), "pmcp-claimant-"));
  dirs.push(base);
  const main = join(base, "repo");
  const desk = join(base, "desk-a");
  const gitDir = join(main, ".git", "worktrees", "desk-a");
  mkdirSync(gitDir, { recursive: true });
  mkdirSync(desk, { recursive: true });
  writeFileSync(join(main, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(gitDir, "commondir"), "../..\n");
  writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/worktree-desk-a\n");
  writeFileSync(join(desk, ".git"), `gitdir: ${gitDir}\n`);
  return { main, desk };
}

describe("git.shared_checkout deny_foreign_claimants", () => {
  it("refuses edits inside another live session's linked worktree on antigravity", async () => {
    const { desk } = fakeWorktree();
    const store = scratchStore();
    store.registry.upsert("peer-session", {
      alias: "peer-a",
      worktree: desk,
      pid: process.pid,
      status: "working",
    });
    const policy = compiled(
      [
        guard("git.shared_checkout", "deny", {
          deny_foreign_claimants: true,
        }),
      ],
      { targets: ["antigravity"] },
    );
    const edit = RUNTIMES.antigravity.normalize(
      "PreToolUse",
      {
        ...fixture("antigravity", "PreToolUse.write_to_file"),
        toolCall: {
          name: "write_file",
          args: { Path: join(desk, "file.ts"), Content: "export {};\n" },
        },
      },
      desk,
    )!;
    const result = await decide(edit, policy, { store });
    expect(result.verdict).toBe("deny");
    expect(result.reason).toContain("peer-a");
  });

  it("still only warns on the shared checkout and ignores dead claimant records", async () => {
    const { main, desk } = fakeWorktree();
    const store = scratchStore();
    store.registry.upsert("dead-session", {
      alias: "gone-peer",
      worktree: desk,
      pid: 999_999_999,
      status: "working",
    });
    const policy = compiled(
      [
        guard("git.shared_checkout", "deny", {
          deny_foreign_claimants: true,
        }),
      ],
      { targets: ["claude"] },
    );

    const deskEdit = {
      contract: 2 as const,
      runtime: "claude" as const,
      event: "before_tool" as const,
      session: { id: "self-session" },
      cwd: desk,
      projectRoot: main,
      tool: {
        kind: "edit" as const,
        native: "Edit",
        paths: [join(desk, "a.ts")],
      },
    };
    const deadResult = await decide(deskEdit, policy, { store });
    expect(deadResult.verdict).toBeUndefined();

    const sharedEdit = {
      contract: 2 as const,
      runtime: "claude" as const,
      event: "before_tool" as const,
      session: { id: "self-session" },
      cwd: main,
      projectRoot: main,
      tool: {
        kind: "edit" as const,
        native: "Edit",
        paths: [join(main, "a.ts")],
      },
    };
    const sharedResult = await decide(sharedEdit, policy, { store });
    expect(sharedResult.verdict).toBeUndefined();
    expect(sharedResult.context?.join("\n")).toContain("shared checkout");
  });
});

describe("external.previewText with append edits", () => {
  it("appends content to the existing file text so pre-write checks inspect the combined result", () => {
    const base = mkdtempSync(join(tmpdir(), "pmcp-append-"));
    dirs.push(base);
    const file = join(base, "AGENTS.md");
    writeFileSync(file, "line1\n");
    expect(
      previewText({ path: file, content: "line2\n", append: true }, base),
    ).toBe("line1\nline2\n");
  });
});

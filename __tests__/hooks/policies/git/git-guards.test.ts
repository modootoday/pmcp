import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, type TestContext } from "vitest";

import type { RuntimeId } from "../../../../src/hooks/contract.js";
import { gitProbe } from "../../../../src/hooks/policies/git-probe.js";
import {
  cases,
  compiled,
  decide,
  fixture,
  guard,
  runShell,
} from "../../helpers.js";
import { RUNTIMES as ADAPTERS } from "../../../../src/hooks/runtimes/index.js";

const RUNTIMES: RuntimeId[] = ["claude", "codex"];

function repoWithWorktree(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pmcp-git-guard-")));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const main = join(root, "main");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, stdio: "pipe" });
  execFileSync("git", ["init", "-q", "-b", "main", main]);
  git(
    main,
    "-c",
    "user.email=t@t",
    "-c",
    "user.name=t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  );
  git(main, "worktree", "add", "-q", "-b", "feature", join(root, "desk"));
  return { main, desk: join(root, "desk") };
}

async function shellIn(
  runtime: RuntimeId,
  cwd: string,
  command: string,
  policy = compiled([guard("git.forced_branch_move")]),
) {
  const adapter = ADAPTERS[runtime];
  const payload = {
    ...fixture(runtime, "PreToolUse.Bash"),
    cwd,
    tool_input: { command },
  };
  const input = adapter.normalize("PreToolUse", payload, cwd)!;
  return decide(input, policy, { git: gitProbe });
}

const discard = compiled([guard("git.discard_work", "graded")]);

describe.each(RUNTIMES)("git guards on %s payloads", (runtime) => {
  const push = cases("git", "push-without-verify");
  it.each(push.blocked)(
    "git.push_without_verify denies %s",
    async (command) => {
      expect(
        (
          await runShell(
            runtime,
            compiled([guard("git.push_without_verify")]),
            command,
          )
        ).verdict,
      ).toBe("deny");
    },
  );
  it.each(push.allowed)(
    "git.push_without_verify allows %s",
    async (command) => {
      expect(
        (
          await runShell(
            runtime,
            compiled([guard("git.push_without_verify")]),
            command,
          )
        ).verdict,
      ).toBeUndefined();
    },
  );

  const bypass = cases("git", "gate-bypass-env") as unknown as {
    options: Record<string, unknown>;
    blocked: string[];
    allowed: string[];
  };
  const bypassPolicy = compiled([
    guard("git.gate_bypass_env", "deny", bypass.options),
  ]);
  it.each(bypass.blocked)("git.gate_bypass_env denies %s", async (command) => {
    expect((await runShell(runtime, bypassPolicy, command)).verdict).toBe(
      "deny",
    );
  });
  it.each(bypass.allowed)("git.gate_bypass_env allows %s", async (command) => {
    expect(
      (await runShell(runtime, bypassPolicy, command)).verdict,
    ).toBeUndefined();
  });

  it("git.forced_branch_move denies moving a branch checked out in another worktree", async (t) => {
    const { main } = repoWithWorktree(t);
    expect(
      (await shellIn(runtime, main, "git branch -f feature HEAD")).verdict,
    ).toBe("deny");
    expect(
      (await shellIn(runtime, main, "git branch --force feature HEAD")).verdict,
    ).toBe("deny");
    expect(
      (await shellIn(runtime, main, "arks branch -f feature HEAD")).verdict,
    ).toBe("deny");
  });

  it("git.forced_branch_move allows a forced move of a branch no other worktree holds", async (t) => {
    const { main, desk } = repoWithWorktree(t);
    expect(
      (await shellIn(runtime, main, "git branch -f spare HEAD")).verdict,
    ).toBeUndefined();
    expect(
      (await shellIn(runtime, desk, "git branch -f feature HEAD")).verdict,
    ).toBeUndefined();
    expect(
      (await shellIn(runtime, main, "git branch feature-2")).verdict,
    ).toBeUndefined();
  });

  it("git.discard_work denies discarding work in the shared checkout or another session's worktree", async (t) => {
    const { main, desk } = repoWithWorktree(t);
    const other = join(main, "..", "other");
    execFileSync("git", ["worktree", "add", "-q", "-b", "other", other], {
      cwd: main,
      stdio: "pipe",
    });
    const denied = [
      [main, "git reset --hard"],
      [main, "git stash pop"],
      [desk, `git -C ${main} clean -fd`],
      [desk, `cd ${other} && git checkout -- src`],
      [desk, `git -C ${other} restore .`],
      [desk, `git -C ${main} stash`],
      [main, "arks reset --hard"],
      [desk, `arks -C ${main} kinetic disable --purge`],
    ];
    for (const [cwd, command] of denied) {
      const decision = await shellIn(runtime, cwd!, command!, discard);
      expect(decision.verdict, command).toBe("deny");
    }
    expect(
      (await shellIn(runtime, desk, `git -C ${main} reset --hard`, discard))
        .reason,
    ).toContain("the shared checkout");
  });

  it("git.discard_work only warns in the session's own worktree and passes what keeps work", async (t) => {
    const { main, desk } = repoWithWorktree(t);
    const own = await shellIn(runtime, desk, "git reset --hard", discard);
    expect(own.verdict).toBeUndefined();
    expect(own.context?.join("\n")).toContain(
      "git reset --hard throws away uncommitted work",
    );
    const passed = [
      [main, "git stash list"],
      [main, "git reset --soft HEAD~1"],
      [main, "git checkout main"],
      [main, "git restore --staged src"],
      [main, "git clean -n"],
      [desk, "git status"],
      [main, "arks kinetic disable"],
      [main, "arks kinetic status"],
    ];
    for (const [cwd, command] of passed) {
      const decision = await shellIn(runtime, cwd!, command!, discard);
      expect(decision.verdict, command).toBeUndefined();
      expect(decision.context, command).toBeUndefined();
    }
  });

  it("git.kinetic_switch refuses switching Kinetic where worktrees share the repository", async (t) => {
    const { main, desk } = repoWithWorktree(t);
    const kinetic = compiled([guard("git.kinetic_switch")]);
    for (const [cwd, command] of [
      [desk, "arks kinetic enable"],
      [main, "arks kinetic disable"],
      [desk, `arks -C ${main} kinetic disable --purge`],
      [main, "arks init --kinetic"],
      [main, "arks init-db --kinetic"],
      [desk, "arks ws spawn scratch"],
      [desk, "arks workspace spawn scratch --cow"],
      [main, "arks sandbox fork trial"],
    ]) {
      const decision = await shellIn(runtime, cwd!, command!, kinetic);
      expect(decision.verdict, command).toBe("deny");
      expect(decision.reason, command).toContain("whole repository");
    }
    for (const command of ["arks kinetic status", "git init", "arks sl"])
      expect(
        (await shellIn(runtime, desk, command, kinetic)).verdict,
        command,
      ).toBeUndefined();
    mkdirSync(join(main, ".git/arks/kinetic"), { recursive: true });
    expect(
      (await shellIn(runtime, desk, "arks ws spawn scratch", kinetic)).verdict,
    ).toBeUndefined();
    expect(
      (await shellIn(runtime, desk, "arks kinetic disable", kinetic)).verdict,
    ).toBe("deny");
  });

  it("git.kinetic_switch passes a repository without linked worktrees", async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "pmcp-kinetic-")));
    t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    execFileSync("git", ["init", "-q", "-b", "main", root]);
    const kinetic = compiled([guard("git.kinetic_switch")]);
    expect(
      (await shellIn(runtime, root, "arks kinetic enable", kinetic)).verdict,
    ).toBeUndefined();
  });
});

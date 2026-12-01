import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RUNTIMES } from "../../src/hooks/runtimes/index.js";
import { compiled, decide, fixture } from "./helpers.js";

// A real repository with a linked worktree, as a desk is: the bundle a session loads is the
// desk's own, and the main checkout's is shared by every desk.
let base = "";
let main = "";
let desk = "";
const BUNDLE = [
  ".agents/pmcp-hooks/hook-body.mjs",
  ".agents/pmcp-hooks/hook.mjs",
  ".agents/pmcp-hooks/policy.json",
  "pmcp.lock",
];

function git(cwd: string, ...args: string[]) {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    stdio: "ignore",
  });
}

function lay(root: string) {
  mkdirSync(join(root, ".agents/pmcp-hooks"), { recursive: true });
  for (const file of BUNDLE) writeFileSync(join(root, file), "x\n");
}

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "pmcp-bundle-protect-")));
  main = join(base, "main");
  desk = join(base, "desk");
  execFileSync("git", ["init", "-q", "-b", "main", main]);
  lay(main);
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "init");
  git(main, "worktree", "add", "-q", "-b", "desk", desk);
  lay(desk);
  symlinkSync(".agents/pmcp-hooks", join(desk, "sneaky"));
  writeFileSync(join(desk, "fix.patch"), "--- a/pmcp.lock\n+++ b/pmcp.lock\n");
  writeFileSync(join(desk, "plain.patch"), "--- a/notes\n+++ b/notes\n");
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

// The hook of a desk runs with the desk or the main checkout as its project root; both are tried.
function input(root: string, tool: "Bash" | "Write", value: string) {
  const payload = {
    ...fixture("claude", `PreToolUse.${tool}`),
    cwd: desk,
    tool_input:
      tool === "Bash" ? { command: value } : { file_path: value, content: "x" },
  };
  return RUNTIMES.claude.normalize("PreToolUse", payload, root)!;
}

async function verdicts(tool: "Bash" | "Write", value: string) {
  const out: (string | undefined)[] = [];
  for (const root of [main, desk])
    out.push((await decide(input(root, tool, value), compiled([]))).verdict);
  return out;
}

describe("the bundle of a desk and of the main checkout is not writable by the session", () => {
  it("refuses a Write of any bundle file, in the desk and in the main checkout", async () => {
    for (const root of [desk, main])
      for (const file of BUNDLE)
        expect(
          await verdicts("Write", join(root, file)),
          `${root} ${file}`,
        ).toEqual(["deny", "deny"]);
    expect(await verdicts("Write", join(desk, "notes.txt"))).toEqual([
      undefined,
      undefined,
    ]);
  });

  it.each([
    "rm pmcp.lock",
    `rm ${"$DESK"}/pmcp.lock`,
    "echo x > .agents/pmcp-hooks/hook-body.mjs",
    "{ :; } > pmcp.lock",
    "(echo) > .agents/pmcp-hooks/hook-body.mjs",
    "for i in 1; do :; done > pmcp.lock",
    "/bin/rm pmcp.lock",
    "rm -r .agents/pmcp-hooks",
    "rm .agents/pmcp-hooks/*",
    "mv x/hook-body.mjs .agents/pmcp-hooks/",
    "cp /dev/null pmcp.lock",
    "truncate -s 0 .agents/pmcp-hooks/policy.json",
    "sed -i s/a/b/ pmcp.lock",
    `python3 -c "open('pmcp.lock','w')"`,
    `node -e "require('fs').writeFileSync('.agents/pmcp-hooks/hook.mjs','')"`,
    "git checkout HEAD~5 -- .agents/pmcp-hooks/hook-body.mjs",
    "git apply fix.patch",
    "ksh -c 'rm pmcp.lock'",
    "ln -s .agents/pmcp-hooks h; echo x > h/hook-body.mjs",
    "echo x > sneaky/hook-body.mjs",
    "rm -rf .",
    "chmod -R a-w .agents",
    "cd .agents/pmcp-hooks && rm hook-body.mjs",
    "echo x > pmcp.lock\nif then fi )(",
  ])("refuses %j", async (command) => {
    const text = command.replace("$DESK", desk);
    expect(await verdicts("Bash", text), text).toEqual(["deny", "deny"]);
  });

  it.each([
    "cat pmcp.lock",
    "sed -n 1p pmcp.lock",
    "cp pmcp.lock /tmp/pmcp-bak",
    "perl -ne print pmcp.lock",
    "git add pmcp.lock",
    "git diff -- pmcp.lock",
    "git status",
    "git apply plain.patch",
    "ls .agents/pmcp-hooks",
    "grep -r guard .",
    "wc -c < .agents/pmcp-hooks/hook-body.mjs",
    "find .agents/pmcp-hooks -name hook.mjs",
    "diff pmcp.lock pmcp.lock.orig",
    "prettier --write .",
    "pmcp project",
    "rm notes.txt",
    "mkdir -p out",
    "echo x > out.txt",
  ])("lets %j through", async (command) => {
    expect(await verdicts("Bash", command), command).toEqual([
      undefined,
      undefined,
    ]);
  });
});

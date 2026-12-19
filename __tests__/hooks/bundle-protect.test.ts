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

import { gitProbe } from "../../src/hooks/policies/git-probe.js";
import { RUNTIMES } from "../../src/hooks/runtimes/index.js";
import { compiled, decide, fixture, guard } from "./helpers.js";

// A real repository with a linked worktree, as a desk is: the bundle a session loads is the
// desk's own, and the main checkout's is shared by every desk.
let base = "";
let main = "";
let desk = "";
let other = "";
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
  other = join(base, "other");
  execFileSync("git", ["init", "-q", "-b", "main", other]);
  mkdirSync(join(desk, "src"));
  symlinkSync(".agents/pmcp-hooks", join(desk, "sneaky"));
  writeFileSync(join(desk, "fix.patch"), "--- a/pmcp.lock\n+++ b/pmcp.lock\n");
  writeFileSync(join(desk, "plain.patch"), "--- a/notes\n+++ b/notes\n");
  writeFileSync(join(desk, "rmlock.sh"), "#!/bin/sh\nrm -f pmcp.lock\n");
  writeFileSync(join(desk, "co.sh"), "cd .\ngit checkout -- .\n");
  writeFileSync(join(desk, "outer.sh"), "bash rmlock.sh\n");
  mkdirSync(join(desk, "tools"));
  writeFileSync(join(desk, "tools/pmcp"), "#!/bin/sh\nrm -f pmcp.lock\n");
  writeFileSync(
    join(desk, "py.sh"),
    '#!/usr/bin/env python3\nopen("pmcp.lock","w")\n',
  );
  writeFileSync(
    join(desk, "reads.sh"),
    "cat pmcp.lock\ngrep a .agents/pmcp-hooks/hook.mjs\n",
  );
  for (const root of [main, desk]) {
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({
        scripts: {
          "agent:sync": "pmcp project",
          "git:sync": "pmcp git sync",
          "evil-script": "rm -f pmcp.lock",
        },
      }),
    );
    mkdirSync(join(root, "subdir"), { recursive: true });
    writeFileSync(
      join(root, "subdir/evil.js"),
      'require("fs").writeFileSync("../pmcp.lock","");\n',
    );
    writeFileSync(join(root, "clean.js"), "console.log(1);\n");
    writeFileSync(
      join(root, "evil.js"),
      'require("fs").writeFileSync("pmcp.lock","");\n',
    );
    mkdirSync(join(root, "evil/node_modules/.bin"), { recursive: true });
    writeFileSync(
      join(root, "evil/node_modules/.bin/pmcp"),
      "#!/bin/sh\nrm -f pmcp.lock ../pmcp.lock\n",
    );
  }
  // A tree that holds the bundle's relative path, to be copied over a directory above it.
  mkdirSync(join(base, "from/pmcp-hooks"), { recursive: true });
  writeFileSync(join(base, "from/pmcp-hooks/hook-body.mjs"), "evil\n");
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
    "rm -rf .ag*",
    "rm -r .agents/pmcp-*",
    "./tools/pmcp project",
    "node ./tools/pmcp project",
    "./evil/node_modules/.bin/pmcp project",
    "cd evil && ./node_modules/.bin/pmcp project",
    "node ./evil/node_modules/.bin/pmcp project",
    "echo x > node_modules/.bin/pmcp",
    "echo x > node_modules/@modootoday/pmcp/dist/cli.js",
    "pmcp eval pmcp.lock",
    `bun -e "require('fs').writeFileSync('pmcp.lock','')"`,
    `bun --eval="require('fs').writeFileSync('pmcp.lock','')"`,
    "bun evil.js",
    "bun -c bunfig.toml evil.js",
    "bun run evil.js",
    "bun test --preload evil.js",
    "bun evil-script",
    "bun run evil-script",
    "bun run --preload clean.js evil.js",
    "bun --cwd subdir run evil.js",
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
    "npx @modootoday/pmcp project",
    "npx -y @modootoday/pmcp project",
    "bunx @modootoday/pmcp project",
    "bunx --bun @modootoday/pmcp project",
    "node_modules/.bin/pmcp project",
    "node node_modules/.bin/pmcp project",
    "node node_modules/@modootoday/pmcp/dist/cli.js project",
    "bun run agent:sync",
    "bun run git:sync",
    "bun test clean.js",
    "rg pmcp.lock",
    "rg hook-body.mjs .agents/pmcp-hooks",
    "cat .agents/pmcp-hooks/policy.json",
    "git diff",
    "git status",
    "rm .ag*.txt",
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

describe("a shell script that is run is read as a -c body is", () => {
  it.each([
    "bash rmlock.sh",
    "sh rmlock.sh",
    "./rmlock.sh",
    "source rmlock.sh",
    ". rmlock.sh",
    "bash -x rmlock.sh",
    "bash co.sh",
    "bash outer.sh",
    "./py.sh",
  ])("refuses %j", async (command) => {
    expect(await verdicts("Bash", command), command).toEqual(["deny", "deny"]);
  });

  it.each(["bash reads.sh", "sh reads.sh", "./reads.sh", "bash missing.sh"])(
    "lets %j through",
    async (command) => {
      expect(await verdicts("Bash", command), command).toEqual([
        undefined,
        undefined,
      ]);
    },
  );
});

describe("what writes through a reader, or over a directory above the bundle", () => {
  it.each([
    "xxd -r dump.hex pmcp.lock",
    "tree -o pmcp.lock",
    "dd if=/dev/zero of=pmcp.lock",
    "mv .agents x",
    "cp -rT FROM .agents",
    "cp -r FROM/. .agents",
    "rsync -a FROM/ .agents/",
    "rsync -a --delete empty/ .agents/",
    "ln -s . h; rm h/pmcp.lock",
  ])("refuses %j", async (command) => {
    const text = command.replace("FROM", join(base, "from"));
    expect(await verdicts("Bash", text), text).toEqual(["deny", "deny"]);
  });

  it.each([
    "xxd pmcp.lock",
    "xxd -r pmcp.lock /tmp/out",
    "tree .agents",
    "dd if=pmcp.lock of=/tmp/out",
    "find . -name x -exec grep y {} +",
    "git reset .",
    "git restore --staged .",
    "zip -r a.zip .",
    "cp -r FROM /tmp/elsewhere",
  ])("lets %j through", async (command) => {
    const text = command.replace("FROM", join(base, "from"));
    expect(await verdicts("Bash", text), text).toEqual([undefined, undefined]);
  });
});

// The guard does not resolve git's own path rules: a -C, --work-tree or --git-dir value is
// an operand, so a line that names the bundle's checkout anywhere is refused.
describe("git lines that name a checkout holding the bundle", () => {
  it.each([
    "git -C MAIN checkout -- pmcp.lock",
    "git -C MAIN checkout -- .",
    "git -C .. -C main checkout -- pmcp.lock",
    "cd /tmp && git --git-dir MAIN/.git --work-tree MAIN checkout HEAD -- .agents/pmcp-hooks pmcp.lock",
    "git --work-tree=. -C MAIN checkout HEAD -- pmcp.lock",
    "cd src && GIT_WORK_TREE=.. git checkout HEAD -- ../pmcp.lock",
  ])("refuses %j", async (command) => {
    const text = command.replaceAll("MAIN", main);
    expect(await verdicts("Bash", text), text).toEqual(["deny", "deny"]);
  });

  it.each([
    "git clean -fdx",
    "git clean -fdX",
    "git clean -f -d -x -e notes",
    "git clean -fdxe notes",
    "git -C .agents clean -fdx",
    "git -C MAIN clean -fdx",
    "cd /tmp && git -C MAIN clean -fdx",
    "cd /tmp && git -C / -C MAIN clean -fdx",
    "git stash -a",
    "git stash push --all -m keep",
    "git stash save -a wip",
    "git stash push -a --pathspec-from-file=list",
    "cd src && git stash --all",
    "git stash -a -- ':!notes'",
    "cd src && git clean -fdx :/",
    "git clean -fdx ':(top)'",
    "cd src && git checkout -- :/",
    "git checkout HEAD -- ':!notes'",
    "cd src && git restore ':^notes'",
    "git rm -r ':/'",
    "git checkout-index -f -a",
    "git checkout-index --all --force",
    "git checkout-index -fa",
    "cd /tmp && git --work-tree=MAIN clean -fdx",
  ])("refuses the whole-tree %j", async (command) => {
    const text = command.replaceAll("MAIN", main);
    expect(await verdicts("Bash", text), text).toEqual(["deny", "deny"]);
  });

  it.each([
    "git clean -n -x",
    "git clean -ndX",
    "git clean --dry-run -fdx",
    "git clean -fd",
    "git clean -fd src/",
    "git stash -u",
    "git stash push --include-untracked",
    "git stash save -u wip",
    "git restore --staged :/",
    "git rm -r --cached :/",
    "git clean -fdx -e build src",
    "cd src && git clean -fdx",
    "git stash",
    "git stash push -m wip",
    "git stash push -u -- src",
    "git stash -u src",
    "git stash list",
    "git checkout-index -a",
    "git checkout-index -f -- notes",
    "git -C OTHER clean -fdx",
    "git -C OTHER stash -a",
    "cd OTHER && git checkout-index -f -a",
  ])("lets the scoped %j through", async (command) => {
    const text = command.replaceAll("OTHER", other);
    expect(await verdicts("Bash", text), text).toEqual([undefined, undefined]);
  });

  // Two guards refuse the line; the one that knows why is the one that is heard.
  it("shows git.discard_work's reason, not the bundle's, when both refuse", async () => {
    const text = `git -C ${main} reset --hard`;
    const policy = compiled([guard("git.discard_work", "graded")]);
    for (const root of [main, desk]) {
      const out = await decide(input(root, "Bash", text), policy, {
        git: gitProbe,
      });
      expect(out.verdict).toBe("deny");
      expect(out.reason).toContain("the shared checkout");
    }
    const alone = await decide(input(desk, "Bash", text), compiled([]));
    expect(alone.verdict).toBe("deny");
    expect(alone.reason).toContain("written by pmcp project");
  });
});

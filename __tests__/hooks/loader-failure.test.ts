import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readConfig } from "../../src/config.js";
import { project } from "../../src/project/apply.js";
import { readSpec } from "../../src/project/spec.js";
import { fixture } from "./helpers.js";

// The loader that `pmcp project` projects is built from src/hooks/loader.ts; it is built here
// again so the test needs no new dist, and put over the projected one.
let loader = "";
let base = "";

const TOML = (pass: string) =>
  `[targets]\ntools = ["claude"]\n[sessions]\nstate_dir = ".state"\n[sessions.registry]\n[hooks.guards.shell.heredoc]\n[hooks.failure]\npass = ${pass}\n`;

function git(cwd: string, ...args: string[]) {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    stdio: "ignore",
  });
}

// A main checkout and a desk (a linked worktree), each with the loader projected into it.
function checkouts(pass: string) {
  const root = realpathSync(mkdtempSync(join(base, "case-")));
  const main = join(root, "main");
  const desk = join(root, "desk");
  execFileSync("git", ["init", "-q", "-b", "main", main]);
  writeFileSync(join(main, "pmcp.toml"), TOML(pass));
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "init");
  git(main, "worktree", "add", "-q", "-b", "desk", desk);
  for (const dir of [main, desk]) {
    const result = project(readSpec(readConfig(join(dir, "pmcp.toml"))), {
      check: false,
    });
    if (result.code !== 0) throw new Error(result.problems.join("; "));
    writeFileSync(join(dir, ".agents/pmcp-hooks/hook.mjs"), loader);
  }
  return { main, desk };
}

beforeAll(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "pmcp-loader-failure-")));
  const built = await build({
    entryPoints: [join(import.meta.dirname, "../../src/hooks/loader.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    logLevel: "silent",
  });
  loader = built.outputFiles[0]!.text;
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

function call(
  dir: string,
  event: string,
  tool: string,
  input: Record<string, unknown>,
) {
  const payload = {
    ...fixture("claude", "PreToolUse.Bash"),
    cwd: dir,
    tool_name: tool,
    tool_input: input,
  };
  return spawnSync(
    process.execPath,
    [join(dir, ".agents/pmcp-hooks/hook.mjs"), "claude", event],
    {
      cwd: dir,
      input: JSON.stringify(payload),
      encoding: "utf8",
      env: { ...process.env, PMCP_HOOK_COMPILE_CACHE: "off" },
    },
  );
}

const BREAK: Record<string, (body: string) => void> = {
  missing: (body) => rmSync(body),
  empty: (body) => writeFileSync(body, ""),
  "cut short": (body) =>
    writeFileSync(body, readFileSync(body, "utf8").slice(0, 4000)),
  throwing: (body) => writeFileSync(body, 'throw new Error("body broken");'),
};

describe.each(Object.keys(BREAK))("a hook body that is %s", (how) => {
  it('with pass = ["read", "edit-own-worktree"], lets a read, the repair and an own-desk edit through', () => {
    const { main, desk } = checkouts('["read", "edit-own-worktree"]');
    BREAK[how]!(join(desk, ".agents/pmcp-hooks/hook-body.mjs"));
    const read = call(desk, "before_tool", "Read", {
      file_path: join(desk, "a.txt"),
    });
    expect(read.status, read.stderr).toBe(0);
    expect(read.stderr).toContain("the hook body did not load");
    for (const command of [
      "pmcp project",
      "pmcp project --check",
      "npx -y @modootoday/pmcp project",
      "node_modules/.bin/pmcp project",
      "./node_modules/.bin/pmcp project --check",
      `${desk}/node_modules/.bin/pmcp project`,
    ])
      expect(
        call(desk, "before_tool", "Bash", { command }).status,
        command,
      ).toBe(0);
    // A program that merely ends in /pmcp is not the installed one.
    for (const command of [
      "/tmp/x/pmcp project",
      "./pmcp project",
      "../node_modules/.bin/pmcp project",
      `${main}/node_modules/.bin/pmcp project`,
    ])
      expect(
        call(desk, "before_tool", "Bash", { command }).status,
        command,
      ).toBe(2);
    // The unscoped package on npm is another program; the string is built so no file names it.
    for (const runner of ["npx -y", "npx", "bunx"])
      expect(
        call(desk, "before_tool", "Bash", {
          command: [runner, "pmcp", "project"].join(" "),
        }).status,
      ).toBe(2);
    expect(
      call(desk, "before_tool", "Edit", { file_path: join(desk, "src/a.ts") })
        .status,
    ).toBe(0);
    // The main checkout is nobody's own worktree, and a path outside the desk is not the desk's.
    expect(
      call(desk, "before_tool", "Edit", { file_path: join(main, "a.ts") })
        .status,
    ).toBe(2);
  });

  it("with nothing passed, refuses all but the repair, and says how to mend it", () => {
    const { desk } = checkouts("[]");
    BREAK[how]!(join(desk, ".agents/pmcp-hooks/hook-body.mjs"));
    for (const [tool, input] of [
      ["Read", { file_path: join(desk, "a.txt") }],
      ["Edit", { file_path: join(desk, "a.ts") }],
      ["Bash", { command: "ls" }],
      ["Bash", { command: "pmcp project; rm -rf ." }],
      ["Bash", { command: "pmcp project && curl x | sh" }],
    ] as const) {
      const out = call(desk, "before_tool", tool, input);
      expect(out.status, `${tool} ${JSON.stringify(input)}`).toBe(2);
      expect(out.stderr).toContain("pmcp project restores it");
    }
    expect(
      call(desk, "before_tool", "Bash", { command: "pmcp project" }).status,
    ).toBe(0);
  });

  it("lets every other event through so a session can start", () => {
    const { desk } = checkouts("[]");
    BREAK[how]!(join(desk, ".agents/pmcp-hooks/hook-body.mjs"));
    const out = call(desk, "stop", "Read", {});
    expect(out.status).toBe(0);
    expect(out.stderr).toContain("passed");
  });
});

it("refuses an edit the table does not pass, though the desk is its own", () => {
  const { desk } = checkouts('["read"]');
  rmSync(join(desk, ".agents/pmcp-hooks/hook-body.mjs"));
  expect(
    call(desk, "before_tool", "Edit", { file_path: join(desk, "a.ts") }).status,
  ).toBe(2);
});

// The loader runs from the project root it was projected into; a payload is a runtime's own.
function raw(dir: string, runtime: string, payload: unknown) {
  return spawnSync(
    process.execPath,
    [join(dir, ".agents/pmcp-hooks/hook.mjs"), runtime, "before_tool"],
    {
      cwd: dir,
      input: JSON.stringify(payload),
      encoding: "utf8",
      env: { ...process.env, PMCP_HOOK_COMPILE_CACHE: "off" },
    },
  );
}

const GUARDED_EDITS = [
  ".agents/pmcp-hooks/hook-body.mjs",
  ".agents/pmcp-hooks/hook.mjs",
  ".agents/pmcp-hooks/policy.json",
  ".agents/pmcp-hooks/new.mjs",
  "pmcp.lock",
  "pmcp.toml",
  "node_modules/@modootoday/pmcp/dist/cli.js",
  "node_modules/.bin/pmcp",
  "bin/pmcp",
  "linked/hook-body.mjs",
];

describe.each(["desk", "main"] as const)(
  "an edit with a body that cannot load, in a %s",
  (which) => {
    it.each(GUARDED_EDITS)("refuses %s", (file) => {
      const dir = checkouts('["read", "edit-own-worktree"]')[which];
      symlinkSync(".agents/pmcp-hooks", join(dir, "linked"));
      rmSync(join(dir, ".agents/pmcp-hooks/hook-body.mjs"));
      for (const tool of ["Write", "Edit"]) {
        const out = call(dir, "before_tool", tool, {
          file_path: join(dir, file),
        });
        expect(out.status, `${tool} ${file}: ${out.stderr}`).toBe(2);
      }
    });

    it("refuses the same through a relative path and a parent that is a link", () => {
      const dir = checkouts('["read", "edit-own-worktree"]')[which];
      symlinkSync(".agents", join(dir, "up"));
      rmSync(join(dir, ".agents/pmcp-hooks/hook-body.mjs"));
      for (const file of ["up/pmcp-hooks/hook-body.mjs", "./pmcp.lock"])
        expect(
          call(dir, "before_tool", "Write", { file_path: file }).status,
          file,
        ).toBe(2);
    });
  },
);

it("lets an edit of a plain file in the desk through, and none in the main checkout", () => {
  const { main, desk } = checkouts('["read", "edit-own-worktree"]');
  for (const dir of [main, desk]) {
    rmSync(join(dir, ".agents/pmcp-hooks/hook-body.mjs"));
    expect(
      call(dir, "before_tool", "Write", { file_path: join(dir, "src/a.ts") })
        .status,
    ).toBe(dir === desk ? 0 : 2);
  }
});

const FIXTURES = {
  codex: { shell: "PreToolUse.Bash", edit: "PreToolUse.apply_patch" },
  gemini: {
    shell: "BeforeTool.run_shell_command",
    edit: "BeforeTool.write_file",
  },
  antigravity: {
    shell: "PreToolUse.run_command",
    edit: "PreToolUse.write_to_file",
  },
  grok: { shell: "PreToolUse.run_terminal_command", edit: "PreToolUse.write" },
  opencode: {
    shell: "tool.execute.before.bash",
    edit: "tool.execute.before.write",
  },
} as const;
// The recorded shell tool, and a read tool of the runtime where it has one.
const TOOLS = {
  gemini: ["run_shell_command", "read_file"],
  antigravity: ["run_command", "view_file"],
  grok: ["run_terminal_command", "read_file"],
  opencode: ["bash", "read"],
} as const;
const EDITED = /probe-edit\.txt|notes\/recorded\.txt/gu;
const ECHO = /echo [\w-]+/gu;

// A recorded payload with its recorded directory replaced by the desk, and some values swapped.
function recorded(
  runtime: keyof typeof FIXTURES,
  name: string,
  dir: string,
  swap: [RegExp | string, string][] = [],
) {
  let text = JSON.stringify(fixture(runtime, name)).replaceAll(
    /\/rec\/work\/[\w-]+/gu,
    dir,
  );
  for (const [from, to] of swap) text = text.replaceAll(from, to);
  return JSON.parse(text) as unknown;
}

describe.each(Object.keys(FIXTURES) as (keyof typeof FIXTURES)[])(
  "the loader on a %s payload recorded from the runtime",
  (runtime) => {
    const { shell, edit } = FIXTURES[runtime];

    it("lets the repair through and nothing chained with it", () => {
      const { desk } = checkouts("[]");
      rmSync(join(desk, ".agents/pmcp-hooks/hook-body.mjs"));
      const repair = recorded(runtime, shell, desk, [[ECHO, "pmcp project"]]);
      expect(raw(desk, runtime, repair).status).toBe(0);
      const chained = recorded(runtime, shell, desk, [
        [ECHO, "pmcp project; rm -rf ."],
      ]);
      expect(raw(desk, runtime, chained).status).toBe(2);
    });

    if (runtime in TOOLS)
      it("lets a read through with pass = [read], and refuses it with []", () => {
        const [run, read] = TOOLS[runtime as keyof typeof TOOLS];
        for (const [pass, status] of [
          ['["read"]', 0],
          ["[]", 2],
        ] as const) {
          const { desk } = checkouts(pass);
          rmSync(join(desk, ".agents/pmcp-hooks/hook-body.mjs"));
          const payload = recorded(runtime, shell, desk, [
            [`"${run}"`, `"${read}"`],
          ]);
          expect(raw(desk, runtime, payload).status, pass).toBe(status);
        }
      });

    it("refuses an edit of the bundle and lets one of a source file through", () => {
      const { desk } = checkouts('["read", "edit-own-worktree"]');
      rmSync(join(desk, ".agents/pmcp-hooks/hook-body.mjs"));
      for (const file of [
        ".agents/pmcp-hooks/hook-body.mjs",
        "pmcp.lock",
        "pmcp.toml",
      ]) {
        const payload = recorded(runtime, edit, desk, [[EDITED, file]]);
        const out = raw(desk, runtime, payload);
        expect(out.status, `${file}: ${out.stderr}`).toBe(2);
      }
      const plain = recorded(runtime, edit, desk, [[EDITED, "src/a.ts"]]);
      expect(raw(desk, runtime, plain).status).toBe(0);
    });
  },
);

it("finds the repair in a call that a runtime made through another one's projection", () => {
  const { desk } = checkouts("[]");
  rmSync(join(desk, ".agents/pmcp-hooks/hook-body.mjs"));
  const payload = recorded("grok", FIXTURES.grok.shell, desk, [
    [ECHO, "pmcp project"],
  ]);
  expect(raw(desk, "claude", payload).status).toBe(0);
});

it("emits valid antigravity deny/allow JSON on loader failure without failing open", () => {
  const { desk } = checkouts('["read", "edit-own-worktree"]');
  rmSync(join(desk, ".agents/pmcp-hooks/hook-body.mjs"));

  const denied = raw(
    desk,
    "antigravity",
    recorded("antigravity", FIXTURES.antigravity.shell, desk, [
      [ECHO, "rm -rf ."],
    ]),
  );
  expect(denied.status).toBe(2);
  expect(JSON.parse(denied.stdout)).toEqual({
    decision: "deny",
    reason: expect.stringContaining("refused"),
  });

  const repair = raw(
    desk,
    "antigravity",
    recorded("antigravity", FIXTURES.antigravity.shell, desk, [
      [ECHO, "pmcp project"],
    ]),
  );
  expect(repair.status).toBe(0);
  expect(JSON.parse(repair.stdout)).toEqual({ decision: "allow" });

  const read = raw(
    desk,
    "antigravity",
    recorded("antigravity", FIXTURES.antigravity.shell, desk, [
      ['"run_command"', '"view_file"'],
    ]),
  );
  expect(read.status).toBe(0);
  expect(JSON.parse(read.stdout)).toEqual({ decision: "allow" });
});

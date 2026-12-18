import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";

import { Ui } from "../../src/cli/ui.js";
import { dispatch } from "../../src/commands/index.js";
import { validatePublished as validate } from "../cli-surface/json-schema.js";
import { workspace } from "./affected-fixture.js";
import { isolateGit, sh } from "./fixture.js";

beforeAll(isolateGit);

function capture(): { ui: Ui; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    ui: new Ui({
      env: {},
      stdout: { write: (t: string) => out.push(t) },
      stderr: { write: (t: string) => err.push(t) },
    }),
    out,
    err,
  };
}

function scratchConfig(body: string): string {
  const path = join(
    mkdtempSync(join(tmpdir(), "pmcp-affected-config-")),
    "draft.toml",
  );
  writeFileSync(path, body);
  return path;
}

it("reads a --config file from outside the checkout and prints members", async () => {
  const ws = workspace();
  ws.write("packages/a/src/index.ts", "export const a = 2;\n");
  ws.write("docs/readme.md", "changed\n");
  ws.commit("edit");
  const path = scratchConfig(
    '[git.affected]\nunmapped = "report"\nconsumers = true\n',
  );
  const wide = capture();
  expect(
    await dispatch(["git", "affected", "--base", "HEAD~1", "--config", path], {
      cwd: ws.root,
      ui: wide.ui,
      env: process.env,
    }),
  ).toBe(0);
  expect(wide.out.join("")).toBe("packages/a\npackages/b\ntools/c\n");
  expect(wide.err.join("")).toContain("unmapped, not tested: docs/readme.md");
  const narrow = capture();
  await dispatch(
    ["git", "affected", "--base", "HEAD~1", "--tests-only", "--config", path],
    { cwd: ws.root, ui: narrow.ui, env: process.env },
  );
  expect(narrow.out.join("")).toBe("packages/a\n");
});

it("prints the versioned JSON shape", async () => {
  const ws = workspace();
  ws.write("packages/a/src/index.ts", "export const a = 2;\n");
  ws.commit("edit");
  const path = scratchConfig("[git.affected]\n");
  const io = capture();
  await dispatch(
    ["git", "affected", "--base", "HEAD~1", "--json", "--config", path],
    { cwd: ws.root, ui: io.ui, env: process.env },
  );
  const parsed = JSON.parse(io.out.join("")).data;
  expect(parsed).toMatchObject({
    schema: "pmcp.git.affected.v1",
    all: false,
    selected: ["packages/a"],
    changed: ["packages/a"],
  });
  expect(validate("git-affected", parsed)).toEqual([]);
  const all = capture();
  await dispatch(
    [
      "git",
      "affected",
      "--base",
      "HEAD~1",
      "--json",
      "--config",
      scratchConfig("[catalog]\n"),
    ],
    { cwd: ws.root, ui: all.ui, env: process.env },
  );
  const everything = JSON.parse(all.out.join("")).data;
  expect(everything.selected).toBe("ALL");
  expect(validate("git-affected", everything)).toEqual([]);
});

it("answers ALL with exit 0 when nothing describes the workspace", async () => {
  const ws = workspace();
  ws.write("packages/a/src/index.ts", "export const a = 2;\n");
  ws.commit("edit");
  const io = capture();
  const path = scratchConfig("[catalog]\n");
  expect(
    await dispatch(["git", "affected", "--base", "HEAD~1", "--config", path], {
      cwd: ws.root,
      ui: io.ui,
      env: process.env,
    }),
  ).toBe(0);
  expect(io.out.join("")).toBe("ALL\n");
  expect(io.err.join("")).toContain("[git.affected] is absent");
});

it("exits 2 on an unknown [git.affected] key or a missing --base", async () => {
  const ws = workspace();
  const io = capture();
  const path = scratchConfig('[git.affected]\nunmaped = "report"\n');
  expect(
    await dispatch(["git", "affected", "--base", "HEAD", "--config", path], {
      cwd: ws.root,
      ui: io.ui,
      env: process.env,
    }),
  ).toBe(2);
  expect(
    await dispatch(["git", "affected", "--config", path], {
      cwd: ws.root,
      ui: io.ui,
      env: process.env,
    }),
  ).toBe(2);
});

it("names an unfetched submodule pin, its sha and the fetch fix", async () => {
  const ws = workspace();
  ws.write(
    "package.json",
    JSON.stringify({
      name: "root",
      workspaces: ["packages/*", "tools/*", "vendor/*"],
    }) + "\n",
  );
  const subSrc = mkdtempSync(join(tmpdir(), "pmcp-affected-sub-"));
  sh(subSrc, "init", "-q", "-b", "main");
  writeFileSync(
    join(subSrc, "package.json"),
    JSON.stringify({ name: "sublib" }) + "\n",
  );
  sh(subSrc, "add", "package.json");
  sh(subSrc, "commit", "-q", "-m", "sub v1");
  sh(ws.root, "submodule", "add", "-q", subSrc, "vendor/lib");
  ws.commit("add vendor/lib");

  // Advance upstream submodule to a commit missing from the local submodule store.
  writeFileSync(join(subSrc, "index.ts"), "export const v = 2;\n");
  sh(subSrc, "add", "index.ts");
  sh(subSrc, "commit", "-q", "-m", "sub v2");
  const unfetchedSha = sh(subSrc, "rev-parse", "HEAD");
  sh(
    ws.root,
    "update-index",
    "--cacheinfo",
    `160000,${unfetchedSha},vendor/lib`,
  );
  sh(ws.root, "commit", "-q", "-m", "pin unfetched submodule commit");

  const path = scratchConfig("[git.affected]\n");
  const plain = capture();
  expect(
    await dispatch(["git", "affected", "--base", "HEAD~1", "--config", path], {
      cwd: ws.root,
      ui: plain.ui,
      env: process.env,
    }),
  ).toBe(0);
  expect(plain.out.join("")).toBe("ALL\n");
  expect(plain.err.join("")).toContain(
    `ALL: submodule vendor/lib pins ${unfetchedSha}, which no local store has; fetch it (git -C vendor/lib fetch origin ${unfetchedSha}) for a narrower answer`,
  );

  const jsonIo = capture();
  expect(
    await dispatch(
      ["git", "affected", "--base", "HEAD~1", "--json", "--config", path],
      { cwd: ws.root, ui: jsonIo.ui, env: process.env },
    ),
  ).toBe(0);
  const parsed = JSON.parse(jsonIo.out.join("")).data;
  expect(parsed.selected).toBe("ALL");
  expect(parsed.unfetchedSubmodule).toEqual({
    path: "vendor/lib",
    sha: unfetchedSha,
    hint: `git -C vendor/lib fetch origin ${unfetchedSha}`,
  });
  expect(validate("git-affected", parsed)).toEqual([]);
});

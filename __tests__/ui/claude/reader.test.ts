import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, type TestContext } from "vitest";

import { Ui } from "../../../src/cli/ui.js";
import { dispatch } from "../../../src/commands/index.js";
import {
  parseStatus,
  parseUiSettings,
  STATUS_ARGS,
  STATUS_SCHEMA,
} from "../../../src/ui/claude/reader/index.js";

const envelope = (data: object, more: object = {}) =>
  JSON.stringify({ schema: STATUS_SCHEMA, ok: true, data, ...more });

const SINCE = "2026-10-19T11:55:00.000Z";

describe("the mod reads pmcp sessions status --json", () => {
  it("takes the live sessions of every runtime, the pause, a lease and the latest broadcast", () => {
    const snapshot = parseStatus(
      envelope({
        live: [
          { session: "1111", runtime: "claude", alias: "desk-a", live: true },
          { session: "2222", runtime: "codex", behind: 2, live: true },
          { session: "3333", runtime: "gemini", live: false },
          { runtime: "claude" },
        ],
        pause: { by: "1111", reason: "rebasing main", since: SINCE },
        leases: [
          { name: "lockfile", pid: 7, subject: "newer", since: SINCE },
          { name: "schema", pid: 8, subject: "older", since: "2026-10-19" },
          { name: "broken" },
        ],
        broadcasts: [
          { id: "1", by: "1111", text: "first", since: SINCE },
          { id: "2", by: "2222", text: "main is frozen", since: SINCE },
        ],
      }),
    );
    expect(snapshot?.records.map((r) => [r.session, r.runtime])).toEqual([
      ["1111", "claude"],
      ["2222", "codex"],
    ]);
    expect(snapshot?.records[1]?.behind).toBe(2);
    expect(snapshot?.pause?.reason).toBe("rebasing main");
    expect(snapshot?.lease?.subject).toBe("older");
    expect(snapshot?.broadcast?.text).toBe("main is frozen");
  });

  it("reads a quiet project as empty, not as no answer", () => {
    expect(
      parseStatus(
        envelope({ live: [], pause: null, leases: [], broadcasts: [] }),
      ),
    ).toEqual({ records: [], pause: null, lease: null, broadcast: null });
  });

  it("gives no snapshot for another schema, a failed envelope or text that is not JSON", () => {
    const data = { live: [{ session: "1111" }] };
    expect(
      parseStatus(JSON.stringify({ schema: "other.v1", ok: true, data })),
    ).toBeNull();
    expect(parseStatus(envelope(data, { ok: false }))).toBeNull();
    expect(parseStatus(envelope(data, { data: null }))).toBeNull();
    expect(parseStatus("pmcp: command not found")).toBeNull();
    expect(parseStatus("")).toBeNull();
  });

  // The parser is pinned to what the command prints, in a project of the test's own.
  it("parses what the CLI itself prints for a project", async (t: TestContext) => {
    const root = mkdtempSync(join(tmpdir(), "pmcp-mod-status-"));
    t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    writeFileSync(
      join(root, "pmcp.toml"),
      '[sessions]\nstate_dir = ".state"\n[sessions.registry]\n',
    );
    mkdirSync(join(root, ".state/sessions"), { recursive: true });
    writeFileSync(
      join(root, ".state/sessions/abcd1234-session.json"),
      JSON.stringify({
        session: "abcd1234-session",
        runtime: "codex",
        status: "working",
        updatedAt: new Date().toISOString(),
      }),
    );
    writeFileSync(
      join(root, ".state/broadcast.json"),
      JSON.stringify({ id: "5", by: "kit", text: "main moved", since: SINCE }),
    );
    let output = "";
    const capture = { write: (text: string) => void (output += text) };
    const code = await dispatch([...STATUS_ARGS], {
      cwd: root,
      env: { HOME: root },
      ui: new Ui({ stdout: capture, stderr: capture }),
    });
    expect(code).toBe(0);
    const snapshot = parseStatus(output);
    expect(snapshot?.records.map((r) => [r.session, r.runtime])).toEqual([
      ["abcd1234-session", "codex"],
    ]);
    expect(snapshot?.broadcast?.text).toBe("main moved");
    expect(snapshot?.pause).toBeNull();
  });
});

describe("mod settings", () => {
  const settings = {
    stateDir: ".state",
    sessionsPane: true,
    statusBand: false,
    commands: true,
    holdForeignEdits: false,
  };

  it("resolves a relative state directory against the project root", () => {
    expect(parseUiSettings(JSON.stringify(settings), "/repo")).toEqual({
      ...settings,
      stateDir: "/repo/.state",
    });
    const parent = { ...settings, stateDir: "../shared/state" };
    expect(
      parseUiSettings(JSON.stringify(parent), "/work/repo")?.stateDir,
    ).toBe("/work/shared/state");
  });

  it("leaves the state directory to the projected hook when none is declared", () => {
    const { stateDir: _declared, ...switches } = settings;
    expect(parseUiSettings(JSON.stringify(switches), "/repo")).toEqual(
      switches,
    );
  });

  it("reads the projected worktree root against the project root", () => {
    const withRoot = { ...settings, worktreeRoot: "../desks" };
    expect(
      parseUiSettings(JSON.stringify(withRoot), "/work/repo")?.worktreeRoot,
    ).toBe("/work/desks");
    expect(
      parseUiSettings(JSON.stringify({ ...settings, worktreeRoot: 3 }), "/r"),
    ).toBeNull();
  });

  it("leaves the mod off for a missing switch or unreadable file", () => {
    const { commands: _omitted, ...partial } = settings;
    expect(parseUiSettings(JSON.stringify(partial), "/repo")).toBeNull();
    expect(parseUiSettings("{", "/repo")).toBeNull();
  });
});

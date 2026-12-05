import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, type TestContext } from "vitest";

import { Ui } from "../../src/cli/ui.js";
import { dispatch } from "../../src/commands/index.js";
import { createFilesStore } from "../../src/sessions/files-store.js";
import { auditLinesFor } from "../../src/sessions/files/audit.js";
import { sentReceipts } from "../../src/sessions/mailbox/tracking.js";
import type { LiveRecord } from "../../src/sessions/types.js";
import { busy } from "../../src/sessions/wake/index.js";
import { operatorToken } from "../operator-token.js";

const MAILBOX = {
  enabled: true,
  ttlMinutes: 30,
  maxDelivered: 5,
  audit: true,
} as const;

const LEAD = "aaaaaaaa-0000-4000-claude-lead";

// A project whose HOME holds a Claude session file pointing at a stand-in inbox socket.
async function claudeProject(t: TestContext, settings?: object) {
  const root = mkdtempSync(join(tmpdir(), "pmcp-busy-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const operator = operatorToken();
  writeFileSync(
    join(root, "pmcp.toml"),
    `[sessions]\nstate_dir = ".state"\n[sessions.mailbox]\n${operator.toml}`,
  );
  mkdirSync(join(root, ".claude/sessions"), { recursive: true });
  if (settings)
    writeFileSync(
      join(root, ".claude/settings.json"),
      JSON.stringify(settings),
    );
  const socket = join(root, "in.sock");
  const posts: string[] = [];
  const server = createServer((connection) => {
    connection.on("data", (part) => posts.push(String(part)));
  });
  t.onTestFinished(() => void server.close());
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  writeFileSync(
    join(root, ".claude/sessions", `${process.pid}.json`),
    JSON.stringify({
      pid: process.pid,
      sessionId: LEAD,
      messagingSocketPath: socket,
    }),
  );
  const store = createFilesStore(join(root, ".state"), { mailbox: MAILBOX });
  const run = async (...argv: string[]) => {
    let output = "";
    const capture = { write: (text: string) => void (output += text) };
    const ui = new Ui({ stdout: capture, stderr: capture });
    const code = await dispatch(argv, {
      cwd: root,
      env: { HOME: root, ...operator.env },
      ui,
    });
    return { code, output };
  };
  const data = async (...argv: string[]) =>
    JSON.parse((await run(...argv, "--json")).output).data;
  return { root, store, posts, run, data };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

describe("a wake to a session the hooks recorded as working", () => {
  it("posts nothing to a working target and records it as deferred", async (t) => {
    const { store, posts, data, run } = await claudeProject(t);
    store.registry.upsert(LEAD, {
      runtime: "claude",
      pid: process.pid,
      status: "working",
    });
    const sent = await data("sessions", "send", "--to", "aaaaaaaa", "go");
    await settle();
    expect(posts).toEqual([]);
    expect(sent.wake).toEqual([
      expect.objectContaining({ session: LEAD, outcome: "deferred" }),
    ]);
    expect(sent.wake[0].detail).toContain(
      "deliver the mail at its next event",
    );
    const [receipt] = await data("sessions", "sent", sent.id);
    expect(receipt.targets[0]).toMatchObject({
      key: LEAD,
      state: "deferred",
      wake: "deferred",
    });
    expect((await run("sessions", "sent", sent.id)).output).toContain(
      "aaaaaaaa deferred: wake deferred ",
    );
  });

  it("posts to an idle target", async (t) => {
    const { store, posts, data } = await claudeProject(t);
    store.registry.upsert(LEAD, {
      runtime: "claude",
      pid: process.pid,
      status: "idle",
    });
    const sent = await data("sessions", "send", "--to", "aaaaaaaa", "go");
    await settle();
    expect(posts).toHaveLength(1);
    expect(sent.wake[0].outcome).toBe("woken");
  });

  it("treats a working record without a hook event for ten minutes as idle", () => {
    const now = Date.parse("2026-12-05T12:00:00Z");
    const record = (updatedAt: string | undefined): LiveRecord => ({
      session: LEAD,
      live: true,
      status: "working",
      ...(updatedAt ? { updatedAt } : {}),
    });
    expect(busy(record("2026-12-05T11:55:00Z"), now)).toBe(true);
    expect(busy(record("2026-12-05T11:49:00Z"), now)).toBe(false);
    expect(busy(record(undefined), now)).toBe(false);
    expect(
      busy({ ...record("2026-12-05T11:59:00Z"), status: "idle" }, now),
    ).toBe(false);
  });
});

describe("a wake the Claude target holds or refuses", () => {
  it("is reported and tracked as refused, not woken", async (t) => {
    const { store, posts, data, run } = await claudeProject(t, {
      crossSessionInbound: "refuse",
    });
    store.registry.upsert(LEAD, { runtime: "claude", pid: process.pid });
    const sent = await data("sessions", "send", "--to", "aaaaaaaa", "go");
    await settle();
    expect(posts).toHaveLength(1);
    expect(sent.wake[0].outcome).toBe("refused");
    const [receipt] = await data("sessions", "sent", sent.id);
    expect(receipt.targets[0]).toMatchObject({
      state: "refused",
      wake: "refused",
    });
    expect((await run("sessions", "sent", sent.id)).output).toContain(
      "aaaaaaaa refused: wake refused ",
    );
  });

  it("is reported and tracked as held for a bypassPermissions target", async (t) => {
    const { store, data, run } = await claudeProject(t);
    store.registry.upsert(LEAD, {
      runtime: "claude",
      pid: process.pid,
      permissionMode: "bypassPermissions",
    });
    const sent = await data("sessions", "send", "--to", "aaaaaaaa", "go");
    expect(sent.wake[0].outcome).toBe("held");
    const [receipt] = await data("sessions", "sent", sent.id);
    expect(receipt.targets[0]).toMatchObject({ state: "held", wake: "held" });
    expect((await run("sessions", "sent", sent.id)).output).toContain(
      "aaaaaaaa held: wake held ",
    );
  });
});

describe("the audit behind pmcp sessions sent", () => {
  it("takes the wake time and outcome from the latest attempt together", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "pmcp-latest-"));
    t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const store = createFilesStore(dir, { mailbox: MAILBOX });
    const message = store.mailbox.send({
      from: { alias: "lead" },
      to: [`session:${LEAD}`],
      body: "go",
    });
    const audit = join(dir, "messages.jsonl");
    const woken = (at: string, outcome: string) =>
      appendFileSync(
        audit,
        `${JSON.stringify({ at, event: "woken", id: message.id, to: LEAD, outcome })}\n`,
      );
    woken("2026-12-05T10:00:00.000Z", "woken");
    woken("2026-12-05T10:05:00.000Z", "held");
    const [receipt] = sentReceipts(store, [message]);
    expect(receipt?.targets).toEqual([
      {
        key: LEAD,
        state: "held",
        wokenAt: "2026-12-05T10:05:00.000Z",
        wake: "held",
      },
    ]);
  });

  it("skips a malformed line and keeps reading past it", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "pmcp-audit-"));
    t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "messages.jsonl");
    const line = (at: string) =>
      JSON.stringify({ at, event: "woken", id: "m1", to: LEAD });
    writeFileSync(
      path,
      [
        line("2026-12-05T10:00:00.000Z"),
        '{"at":"torn',
        "[1,2]",
        JSON.stringify({ at: "x", event: "sent", id: "other" }),
        `${line("2026-12-05T10:01:00.000Z")}\n`,
      ].join("\n"),
    );
    const found = auditLinesFor(path, new Set(["m1"]));
    expect(found.map((entry) => entry.at)).toEqual([
      "2026-12-05T10:00:00.000Z",
      "2026-12-05T10:01:00.000Z",
    ]);
  });

  it("reads a line that spans read chunks", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "pmcp-audit-"));
    t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "messages.jsonl");
    const long = JSON.stringify({
      at: "2026-12-05T10:00:00.000Z",
      event: "woken",
      id: "m1",
      detail: "é".repeat(70_000),
    });
    writeFileSync(path, `${"x".repeat(65_530)}\n${long}`);
    const [entry] = auditLinesFor(path, new Set(["m1"]));
    expect(entry?.["detail"]).toBe("é".repeat(70_000));
  });
});

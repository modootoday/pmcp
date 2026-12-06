import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, type TestContext } from "vitest";

import { Ui } from "../../src/cli/ui.js";
import { dispatch } from "../../src/commands/index.js";
import { createFilesStore } from "../../src/sessions/files-store.js";
import { operatorToken } from "../operator-token.js";

const MAILBOX = {
  enabled: true,
  ttlMinutes: 30,
  maxDelivered: 5,
  audit: true,
} as const;

function project(t: TestContext, mailbox = "[sessions.mailbox]\n") {
  const root = mkdtempSync(join(tmpdir(), "pmcp-mail-receipts-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const operator = operatorToken();
  writeFileSync(
    join(root, "pmcp.toml"),
    `[sessions]\nstate_dir = ".state"\n${mailbox}${operator.toml}`,
  );
  const state = join(root, ".state");
  const store = createFilesStore(state, { mailbox: MAILBOX });
  const live = (session: string) =>
    store.registry.upsert(session, { runtime: "codex", pid: process.pid });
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
  return { run, data, store, live };
}

const KIT = "1234abcd-0000-4000-codex-kit";

describe("pmcp sessions send to a named recipient", () => {
  it("accepts the short id status prints and wakes by default", async (t) => {
    const { run, data, live } = project(t);
    live(KIT);
    const sent = await data("sessions", "send", "--to", "1234abcd", "rebase");
    expect(sent.to).toEqual([`session:${KIT}`]);
    expect(sent.wake).toEqual([
      expect.objectContaining({ session: KIT, outcome: "not-wakeable" }),
    ]);
    const text = await run("sessions", "send", "--to", "1234abcd", "again");
    expect(text.output).toContain("wake 1234abcd (codex) via none");
  });

  it("refuses a short id two sessions share", async (t) => {
    const { run, live } = project(t);
    live(KIT);
    live("1234abcd-1111-4000-codex-bo");
    const result = await run("sessions", "send", "--to", "1234abcd", "hi");
    expect(result.code).toBe(2);
    expect(result.output).toContain("matches 2 sessions");
  });

  it("does not wake with --no-wake, a message to all, or wake = false", async (t) => {
    const { data, run, live, store } = project(t);
    live(KIT);
    const quiet = await data(
      ...["sessions", "send", "--no-wake", "--to", "alias:kit", "hi"],
    );
    expect(quiet).not.toHaveProperty("wake");
    expect(store.mailbox.get(quiet.id)?.wake).toBe(false);
    expect(
      await data("sessions", "send", "--to", "all", "hi"),
    ).not.toHaveProperty("wake");
    const both = await run(
      ...["sessions", "send", "--wake", "--no-wake", "--to", "all", "hi"],
    );
    expect(both.code).toBe(2);
    const off = project(t, "[sessions.mailbox]\nwake = false\n");
    off.live(KIT);
    expect(
      await off.data("sessions", "send", "--to", "1234abcd", "hi"),
    ).not.toHaveProperty("wake");
  });

  it("wakes a recipient named by alias without --wake", async (t) => {
    const { data, store } = project(t);
    store.registry.upsert(KIT, {
      runtime: "codex",
      pid: process.pid,
      alias: "kit",
    });
    const sent = await data("sessions", "send", "--to", "alias:kit", "hi");
    expect(sent.wake).toEqual([
      expect.objectContaining({ session: KIT, runtime: "codex" }),
    ]);
  });

  it("keeps a one-word body after --reply-to", async (t) => {
    const { data } = project(t);
    const first = await data("sessions", "send", "--to", "alias:kit", "ask");
    const answer = await data(
      ...["sessions", "send", "--to", "alias:lead", "--reply-to", first.id],
      "done",
    );
    expect(answer).toMatchObject({ body: "done", replyTo: first.id });
  });

  it("keeps the whole body for send --reply-to and for reply", async (t) => {
    const { data } = project(t);
    const first = await data("sessions", "send", "--to", "alias:kit", "ask");
    const viaSend = await data(
      ...["sessions", "send", "--to", "alias:lead", "--reply-to", first.id],
      "rebased and green",
    );
    expect(viaSend).toMatchObject({
      body: "rebased and green",
      replyTo: first.id,
    });
    const viaReply = await data(
      ...["sessions", "reply", "--by", "kit", first.id, "all done here"],
    );
    expect(viaReply).toMatchObject({
      body: "all done here",
      replyTo: first.id,
    });
  });
});

describe("pmcp sessions sent and the status mail counts", () => {
  it("follows a message from queued to delivered to acked", async (t) => {
    const { run, data, store, live } = project(t);
    live(KIT);
    const message = await data(
      ...["sessions", "send", "--no-wake", "--to", "1234abcd", "hold"],
    );
    let [receipt] = await data("sessions", "sent", message.id);
    expect(receipt.targets).toEqual([{ key: KIT, state: "queued" }]);
    const status = await data("sessions", "status");
    expect(status.mail[KIT]).toMatchObject({
      unread: 1,
      unacked: 1,
      oldestUnreadAt: message.createdAt,
    });
    expect((await run("sessions", "status")).output).toMatch(
      /mail: 1 unread \(oldest \d+s\), 1 unacked/u,
    );

    store.mailbox.markDelivered(KIT, [message.id]);
    [receipt] = await data("sessions", "sent");
    expect(receipt.targets[0]).toMatchObject({ key: KIT, state: "delivered" });
    expect((await data("sessions", "status")).mail[KIT]).toEqual({
      unread: 0,
      unacked: 1,
      oldestUnackedAt: message.createdAt,
    });

    await run("sessions", "ack", "--session", KIT, message.id);
    [receipt] = await data("sessions", "sent", message.id);
    expect(receipt.targets[0]).toMatchObject({
      key: KIT,
      state: "acked",
      deliveredAt: expect.any(String),
      ackedAt: expect.any(String),
    });
    expect((await data("sessions", "status")).mail[KIT]).toEqual({
      unread: 0,
      unacked: 0,
    });
    const text = (await run("sessions", "sent")).output;
    expect(text).toContain(`${message.id} to session:${KIT} sent`);
    expect(text).toContain("1234abcd acked: delivered ");
  });

  it("shows a wake attempt and an unknown id", async (t) => {
    const { run, data, live } = project(t);
    live(KIT);
    const message = await data("sessions", "send", "--to", "1234abcd", "go");
    const [receipt] = await data("sessions", "sent", message.id);
    expect(receipt.targets[0]).toMatchObject({
      key: KIT,
      state: "queued",
      wake: "not-wakeable",
    });
    expect((await run("sessions", "sent", "0000000000000-deadbeef")).code).toBe(
      2,
    );
  });
});

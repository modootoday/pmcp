import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, type TestContext } from "vitest";

import { Ui } from "../../src/cli/ui.js";
import { dispatch } from "../../src/commands/index.js";
import { createFilesStore } from "../../src/sessions/files-store.js";
import { readMailbox } from "../../src/sessions/settings.js";
import { MAILBOX_ON, scratchStore } from "../hooks/helpers.js";
import { operatorToken } from "../operator-token.js";

function cliProject(
  t: TestContext,
  mailbox = "[sessions.mailbox]\nttl_minutes = 30\n",
) {
  const root = mkdtempSync(join(tmpdir(), "pmcp-mailbox-archive-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const operator = operatorToken();
  writeFileSync(
    join(root, "pmcp.toml"),
    `[sessions]\nstate_dir = ".state"\n${mailbox}${operator.toml}`,
  );
  const runIn = async (env: Record<string, string>, ...argv: string[]) => {
    let output = "";
    const capture = { write: (text: string) => void (output += text) };
    const ui = new Ui({ stdout: capture, stderr: capture });
    const code = await dispatch(argv, {
      cwd: root,
      env: { HOME: root, ...operator.env, ...env },
      ui,
    });
    return { code, output };
  };
  const run = (...argv: string[]) => runIn({}, ...argv);
  const state = join(root, ".state");
  const store = createFilesStore(state, { mailbox: MAILBOX_ON });
  return { root, state, store, run, runIn };
}

describe("mailbox archive and retention", () => {
  it("parses optional archive_days without altering defaults when unset", () => {
    expect(readMailbox({})).not.toHaveProperty("archiveDays");
    expect(readMailbox({ archive_days: 0 }).archiveDays).toBe(0);
    expect(readMailbox({ archive_days: 14 }).archiveDays).toBe(14);
    expect(() => readMailbox({ archive_days: -1 })).toThrow(
      "[sessions.mailbox] archive_days must be a non-negative integer",
    );
  });

  it("archives expired messages on sweep with ackedBy, never archives withdrawn broadcasts, and prunes old months", () => {
    const store = scratchStore({
      mailbox: { ...MAILBOX_ON, archiveDays: 30 },
    });
    const m1 = store.mailbox.send({
      from: { alias: "operator" },
      to: ["alias:dani"],
      body: "expired and acked",
      ttlMinutes: 1,
    });
    const m2 = store.mailbox.send({
      from: { alias: "operator" },
      to: ["alias:dani"],
      body: "expired unacked",
      ttlMinutes: 1,
    });
    store.broadcast.post({ by: "operator", text: "withdrawn notice" });
    store.broadcast.clear();

    store.mailbox.ack("@dani", [m1.id]);

    const afterTtl = Date.now() + 2 * 60_000;
    expect(store.mailbox.sweep(afterTtl)).toBe(2);
    expect(store.mailbox.list(afterTtl)).toEqual([]);
    expect(store.mailbox.get(m1.id)).toBeNull();

    const archiveDir = join(store.dir, "archive");
    const files = readdirSync(archiveDir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^\d{4}-\d{2}\.jsonl$/u);

    const lines = readFileSync(join(archiveDir, files[0]!), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines.map((entry) => entry.id)).toEqual([m1.id, m2.id]);
    expect(lines[0].ackedBy).toEqual(["@dani"]);
    expect(lines[1].ackedBy).toBeUndefined();

    // Withdrawn broadcast was not archived.
    expect(store.mailbox.stored().map((m) => m.id)).toEqual([m1.id, m2.id]);
    expect(store.mailbox.find(m1.id)?.body).toBe("expired and acked");

    // Recipient ack state survives sweep via archived ackedBy.
    const dani = {
      key: "new-claude-uuid",
      session: "new-claude-uuid",
      worktree: "/repo/.claude/worktrees/dani",
    };
    const archivedM1 = store.mailbox.find(m1.id)!;
    const archivedM2 = store.mailbox.find(m2.id)!;
    expect(store.mailbox.ackedFor(dani, m1.id, archivedM1)).toBe(true);
    expect(store.mailbox.ackedFor(dani, m2.id, archivedM2)).toBe(false);

    // Pruning 90 days later removes the aged monthly file.
    store.mailbox.sweep(afterTtl + 90 * 86_400_000);
    expect(readdirSync(archiveDir)).toEqual([]);
  });

  it("keeps a message that was swept long after it was created", () => {
    const store = scratchStore({
      mailbox: { ...MAILBOX_ON, archiveDays: 30 },
    });
    const old = store.mailbox.send({
      from: { alias: "operator" },
      to: ["alias:dani"],
      body: "swept three months late",
      ttlMinutes: 1,
    });
    const late = Date.now() + 95 * 86_400_000;

    expect(store.mailbox.sweep(late)).toBe(1);

    expect(store.mailbox.find(old.id)?.body).toBe("swept three months late");
    expect(readdirSync(join(store.dir, "archive"))).toEqual([
      `${new Date(late).toISOString().slice(0, 7)}.jsonl`,
    ]);
  });

  it("skips archiving when archive_days = 0", () => {
    const store = scratchStore({
      mailbox: { ...MAILBOX_ON, archiveDays: 0 },
    });
    store.mailbox.send({
      from: { alias: "operator" },
      to: ["all"],
      body: "ephemeral",
      ttlMinutes: 1,
    });
    expect(store.mailbox.sweep(Date.now() + 2 * 60_000)).toBe(1);
    expect(existsSync(join(store.dir, "archive"))).toBe(false);
    expect(store.mailbox.stored()).toEqual([]);
  });
});

describe("durable linked-worktree desk continuity across runtime swaps", () => {
  it("preserves ack state, sent mail, threads, and alias-targeted replies across session swaps and sweep", async (t) => {
    const { root, state, store, run } = cliProject(t);
    const daniWorktree = join(root, ".claude/worktrees/dani");
    const solWorktree = join(root, ".claude/worktrees/sol");
    const oldDani = "11111111-agy-0001";
    const newDani = "22222222-claude-0002";
    const solSession = "33333333-claude-0003";
    const rootSession = "44444444-root-0004";

    store.registry.upsert(oldDani, {
      runtime: "antigravity",
      worktree: daniWorktree,
    });
    store.registry.upsert(solSession, {
      runtime: "claude",
      worktree: solWorktree,
    });
    store.registry.upsert(rootSession, {
      runtime: "claude",
      worktree: root,
    });

    // 1. oldDani sends a message; from includes alias & desk so replies route durably.
    const fromDani = JSON.parse(
      (
        await run(
          "sessions",
          "send",
          "--json",
          "--session",
          oldDani,
          "--to",
          "alias:sol",
          "please review",
        )
      ).output,
    ).data;
    expect(fromDani.from).toEqual({
      session: oldDani,
      alias: "dani",
      desk: "dani",
    });

    // 2. sol replies -> routes to alias:dani instead of ephemeral session:<oldDani>.
    const solReply = JSON.parse(
      (
        await run(
          "sessions",
          "reply",
          "--json",
          "--session",
          solSession,
          fromDani.id,
          "looks good",
        )
      ).output,
    ).data;
    expect(solReply.to).toEqual(["alias:dani"]);
    expect(solReply.from).toEqual({
      session: solSession,
      alias: "sol",
      desk: "sol",
    });

    // Replying to a non-worktree root session still targets session:<id>.
    const fromRoot = JSON.parse(
      (
        await run(
          "sessions",
          "send",
          "--json",
          "--session",
          rootSession,
          "--to",
          "alias:sol",
          "root ping",
        )
      ).output,
    ).data;
    expect(fromRoot.from).toEqual({ session: rootSession });
    const replyToRoot = JSON.parse(
      (
        await run(
          "sessions",
          "reply",
          "--json",
          "--session",
          solSession,
          fromRoot.id,
          "pong",
        )
      ).output,
    ).data;
    expect(replyToRoot.to).toEqual([`session:${rootSession}`]);

    // 3. Another unread message arrives for alias:dani; oldDani acks solReply only.
    const unackedMsg = JSON.parse(
      (
        await run(
          "sessions",
          "send",
          "--json",
          "--to",
          "alias:dani",
          "still pending",
        )
      ).output,
    ).data;
    expect(
      (await run("sessions", "ack", "--session", oldDani, solReply.id)).code,
    ).toBe(0);
    expect(
      existsSync(join(state, "inbox", "@dani", `${solReply.id}.ack`)),
    ).toBe(true);

    // 4. Desk dani swaps from AGY (oldDani) to Claude (newDani) on the same worktree.
    store.registry.upsert(newDani, {
      runtime: "claude",
      worktree: daniWorktree,
    });

    // Default inbox on newDani shows ONLY the unacked message (no re-spam of acked solReply).
    const newInbox = JSON.parse(
      (await run("sessions", "inbox", "--json", "--session", newDani)).output,
    ).data;
    expect(newInbox.map((m: { id: string }) => m.id)).toEqual([unackedMsg.id]);

    // --sent on newDani includes the pre-swap message sent by oldDani.
    const newSent = JSON.parse(
      (await run("sessions", "inbox", "--json", "--sent", "--session", newDani))
        .output,
    ).data;
    expect(newSent.map((m: { id: string }) => m.id)).toEqual([fromDani.id]);

    // --history on newDani shows both acked solReply and unackedMsg with preserved ack state.
    const beforeSweepHistory = JSON.parse(
      (
        await run(
          "sessions",
          "inbox",
          "--json",
          "--history",
          "--session",
          newDani,
        )
      ).output,
    ).data;
    expect(
      beforeSweepHistory.map((m: { id: string; acked: boolean }) => [
        m.id,
        m.acked,
      ]),
    ).toEqual([
      [solReply.id, true],
      [unackedMsg.id, false],
    ]);

    // 5. Expire and sweep solReply + fromDani -> archived!
    for (const id of [fromDani.id, solReply.id]) {
      const file = join(state, "messages", `${id}.json`);
      const raw = JSON.parse(readFileSync(file, "utf8"));
      writeFileSync(
        file,
        JSON.stringify({ ...raw, expiresAt: new Date(0).toISOString() }),
      );
    }
    expect((await run("sessions", "sweep")).code).toBe(0);

    // --history still sees archived solReply with acked=true & archivedAt.
    const afterSweepHistory = JSON.parse(
      (
        await run(
          "sessions",
          "inbox",
          "--json",
          "--history",
          "--session",
          newDani,
        )
      ).output,
    ).data;
    expect(
      afterSweepHistory.map(
        (m: { id: string; acked: boolean; archivedAt?: string }) => [
          m.id,
          m.acked,
          Boolean(m.archivedAt),
        ],
      ),
    ).toEqual([
      [solReply.id, true, true],
      [unackedMsg.id, false, false],
    ]);
    const historyText = (
      await run("sessions", "inbox", "--history", "--session", newDani)
    ).output;
    expect(historyText).toContain(`${solReply.id} [read, archived]`);

    // --thread and reply work even on archived messages.
    const followUp = JSON.parse(
      (
        await run(
          "sessions",
          "reply",
          "--json",
          "--session",
          newDani,
          solReply.id,
          "merged now",
        )
      ).output,
    ).data;
    expect(followUp.to).toEqual(["alias:sol"]);
    expect(followUp.replyTo).toBe(solReply.id);

    const thread = JSON.parse(
      (
        await run(
          "sessions",
          "inbox",
          "--json",
          "--thread",
          followUp.id,
          "--session",
          newDani,
        )
      ).output,
    ).data;
    expect(thread.map((m: { id: string }) => m.id)).toEqual([
      fromDani.id,
      solReply.id,
      followUp.id,
    ]);
  });
});

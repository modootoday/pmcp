import { describe, expect, it } from "vitest";

import { isEscalation } from "../../src/sessions/mailbox/escalation.js";
import {
  followupTick,
  UNMATCHED_KEY,
} from "../../src/sessions/mailbox/followup.js";
import { followupOf } from "../../src/sessions/mailbox/followup-settings.js";
import { tickIfDue } from "../../src/sessions/mailbox/tick-trigger.js";
import { recipientOfRecord } from "../../src/sessions/mailbox/select.js";
import { readMailbox } from "../../src/sessions/settings.js";
import type {
  LiveRecord,
  MailboxSettings,
  Message,
} from "../../src/sessions/types.js";
import type { WakeResult } from "../../src/sessions/wake/types.js";
import { MAILBOX_ON, scratchStore } from "../hooks/helpers.js";

const SENDER = "aaaaaaaa-sender-0001";
const TARGET = "bbbbbbbb-target-0001";
const LEAD = "cccccccc-orchestrator-0001";
const RESTARTED = "dddddddd-target-0002";
const MINUTE = 60_000;

function fleet(settings: MailboxSettings = MAILBOX_ON, leadAlias?: string) {
  const store = scratchStore({ mailbox: settings });
  store.registry.upsert(SENDER, { runtime: "claude", pid: process.pid });
  store.registry.upsert(TARGET, {
    runtime: "claude",
    pid: process.pid,
    alias: "docs",
  });
  store.registry.upsert(LEAD, {
    runtime: "claude",
    pid: process.pid,
    roles: ["orchestrator"],
    ...(leadAlias ? { alias: leadAlias } : {}),
  });
  const woken: string[] = [];
  const notices: Message[] = [];
  const warnings: string[] = [];
  const hooks = {
    wake: async (message: Message, record: LiveRecord): Promise<WakeResult> => {
      woken.push(`${message.id}>${record.session}`);
      return {
        session: record.session,
        runtime: "claude",
        outcome: "woken",
        detail: "stand-in",
      };
    },
    wakeAll: async (notice: Message) => {
      notices.push(notice);
      return [];
    },
    warn: (text: string) => void warnings.push(text),
  };
  const send = (to: string[], extra: object = {}) =>
    store.mailbox.send({
      from: { session: SENDER },
      to,
      body: "please rebase",
      subject: "rebase",
      ttlMinutes: 600,
      ...extra,
    });
  const at = (message: Message, minutes: number) =>
    Date.parse(message.createdAt) + minutes * MINUTE;
  const events = (id: string) =>
    store.mailbox.history(new Set([id])).map((line) => line.event);
  const recipient = (session: string) =>
    recipientOfRecord(store.registry.get(session)!);
  return {
    store,
    hooks,
    woken,
    notices,
    warnings,
    send,
    at,
    events,
    recipient,
  };
}

describe("[sessions.mailbox] follow-up keys", () => {
  it("leaves them out when unset and applies the defaults", () => {
    const settings = readMailbox({});
    expect(settings).not.toHaveProperty("rewakeAfter");
    expect(settings).not.toHaveProperty("escalateAfter");
    expect(settings).not.toHaveProperty("escalateTo");
    expect(followupOf(settings)).toEqual({
      rewakeMs: 5 * MINUTE,
      escalateMs: 30 * MINUTE,
      escalateTo: "orchestrator",
    });
  });

  it("reads set values, and 0 turns a step off", () => {
    const settings = readMailbox({
      rewake_after: 0,
      escalate_after: 0,
      escalate_to: "lead",
    });
    expect(settings).toMatchObject({
      rewakeAfter: 0,
      escalateAfter: 0,
      escalateTo: "lead",
    });
    expect(followupOf(settings)).toEqual({
      rewakeMs: 0,
      escalateMs: 0,
      escalateTo: "lead",
    });
    expect(
      readMailbox({ rewake_after: 10, escalate_after: 20 }).rewakeAfter,
    ).toBe(10);
  });

  it("refuses negative, fractional or misordered minutes and a bad role", () => {
    expect(() => readMailbox({ rewake_after: -1 })).toThrow(
      "[sessions.mailbox] rewake_after must be a non-negative integer",
    );
    expect(() => readMailbox({ escalate_after: 1.5 })).toThrow(
      "[sessions.mailbox] escalate_after must be a non-negative integer",
    );
    expect(() => readMailbox({ rewake_after: 10, escalate_after: 10 })).toThrow(
      "escalate_after (10) must be greater than rewake_after (10)",
    );
    expect(() => readMailbox({ rewake_after: 40 })).toThrow(
      "escalate_after (30) must be greater than rewake_after (40)",
    );
    expect(() => readMailbox({ escalate_to: "" })).toThrow(
      "[sessions.mailbox] escalate_to must be a role name",
    );
    expect(() => readMailbox({ escalate_to: 3 })).toThrow(
      "[sessions.mailbox] escalate_to must be a role name",
    );
    expect(() => readMailbox({ escalate_to: "session:abc" })).toThrow(
      "escalate_to must be a role name, role:<name> or alias:<name>",
    );
  });

  it("takes a role: or alias: selector as escalate_to", () => {
    expect(readMailbox({ escalate_to: "alias:tweak" }).escalateTo).toBe(
      "alias:tweak",
    );
    expect(readMailbox({ escalate_to: "role:lead" }).escalateTo).toBe(
      "role:lead",
    );
  });

  it("orders only the steps that run, and keeps a set step within ttl_minutes", () => {
    expect(readMailbox({ wake: false, rewake_after: 40 }).rewakeAfter).toBe(40);
    expect(() => readMailbox({ ttl_minutes: 20, escalate_after: 25 })).toThrow(
      "[sessions.mailbox] escalate_after (25) must not exceed ttl_minutes (20)",
    );
    expect(() =>
      readMailbox({ ttl_minutes: 3, rewake_after: 4, escalate_after: 0 }),
    ).toThrow(
      "[sessions.mailbox] rewake_after (4) must not exceed ttl_minutes (3)",
    );
    expect(readMailbox({ ttl_minutes: 10 }).ttlMinutes).toBe(10);
  });

  it("stops the rewake under wake = false but keeps the escalation", () => {
    const followup = followupOf(readMailbox({ wake: false }));
    expect(followup.rewakeMs).toBe(0);
    expect(followup.escalateMs).toBe(30 * MINUTE);
  });
});

describe("following up undelivered direct mail", () => {
  it("wakes an undelivered recipient once more after rewake_after, once", async () => {
    const { store, hooks, woken, send, at, events } = fleet();
    const message = send([`session:${TARGET}`]);
    expect((await followupTick(store, hooks, at(message, 4))).rewoken).toEqual(
      [],
    );
    const report = await followupTick(store, hooks, at(message, 6));
    expect(report.rewoken).toEqual([{ id: message.id, to: TARGET }]);
    expect(report.escalated).toEqual([]);
    await followupTick(store, hooks, at(message, 7));
    expect(woken).toEqual([`${message.id}>${TARGET}`]);
    expect(events(message.id)).toEqual(["sent", "rewoken"]);
  });

  it("acts once when two ticks run at the same time", async () => {
    const { store, hooks, woken, send, at } = fleet();
    const message = send([`session:${TARGET}`]);
    await Promise.all([
      followupTick(store, hooks, at(message, 31)),
      followupTick(store, hooks, at(message, 31)),
    ]);
    expect(woken).toHaveLength(1);
    await Promise.all([
      followupTick(store, hooks, at(message, 37)),
      followupTick(store, hooks, at(message, 37)),
    ]);
    const notices = store.mailbox
      .list(at(message, 37))
      .filter((entry) => isEscalation(entry));
    expect(notices).toHaveLength(1);
  });

  it("rewakes first and escalates only a full rewake_after later", async () => {
    const { store, hooks, notices, send, at, events } = fleet();
    const message = send([`session:${TARGET}`]);
    const first = await followupTick(store, hooks, at(message, 31));
    expect(first.rewoken).toHaveLength(1);
    expect(first.escalated).toEqual([]);
    expect(
      (await followupTick(store, hooks, at(message, 35))).escalated,
    ).toEqual([]);
    expect(
      (await followupTick(store, hooks, at(message, 36))).escalated,
    ).toHaveLength(1);
    expect(notices).toHaveLength(1);
    expect(events(message.id)).toEqual(["sent", "rewoken", "escalated"]);
  });

  it("tells the sender and the escalation role once after escalate_after", async () => {
    const { store, hooks, notices, send, at, events } = fleet();
    const message = send([`session:${TARGET}`]);
    await followupTick(store, hooks, at(message, 6));
    const report = await followupTick(store, hooks, at(message, 31));
    expect(report.escalated).toHaveLength(1);
    expect(notices).toHaveLength(1);
    const notice = notices[0]!;
    expect(notice.from).toEqual({ alias: "pmcp mailbox" });
    expect(notice.kind).toBe("escalation");
    expect(notice.to).toEqual([`session:${SENDER}`, "role:orchestrator"]);
    expect(notice.subject).toBe("undelivered mail: docs (bbbbbbbb)");
    expect(notice.body).toContain(message.id);
    expect(notice.body).toContain("docs (bbbbbbbb)");
    expect(notice.body).toContain("31m");
    expect(report.escalated[0]).toEqual({
      id: message.id,
      to: TARGET,
      notice: notice.id,
    });
    expect(
      (await followupTick(store, hooks, at(message, 45))).escalated,
    ).toEqual([]);
    expect(events(message.id)).toEqual(["sent", "rewoken", "escalated"]);
  });

  it("sends the notice to an alias: escalate_to, which a main session can hold", async () => {
    const settings = { ...MAILBOX_ON, escalateTo: "alias:tweak" };
    const { store, hooks, notices, send, at } = fleet(settings, "tweak");
    const message = send([`session:${TARGET}`]);
    await followupTick(store, hooks, at(message, 6));
    await followupTick(store, hooks, at(message, 31));
    expect(notices[0]!.to).toEqual([`session:${SENDER}`, "alias:tweak"]);
    expect(
      store.mailbox.inbox(recipientOfRecord(store.registry.get(LEAD)!)),
    ).toHaveLength(1);
  });

  it("never follows up an escalation notice, even one nobody was shown", async () => {
    const { store, hooks, woken, notices, send, at } = fleet();
    const message = send([`session:${TARGET}`]);
    await followupTick(store, hooks, at(message, 6));
    await followupTick(store, hooks, at(message, 31));
    const notice = notices[0]!;
    const later = await followupTick(store, hooks, at(message, 120));
    expect(later).toEqual({ rewoken: [], escalated: [] });
    expect(woken.some((entry) => entry.startsWith(notice.id))).toBe(false);
    expect(notices).toHaveLength(1);
  });

  it("names no one in the notice for a sender outside a session but the role", async () => {
    const { store, hooks, notices, at } = fleet();
    const message = store.mailbox.send({
      from: { alias: "operator" },
      to: [`session:${TARGET}`],
      body: "hi",
      ttlMinutes: 600,
    });
    await followupTick(store, hooks, at(message, 6));
    await followupTick(store, hooks, at(message, 31));
    expect(notices[0]!.to).toEqual(["role:orchestrator"]);
  });

  it("counts a notice as never sent by a session aliased pmcp", async () => {
    const { store, hooks, notices, send, at } = fleet(MAILBOX_ON, "pmcp");
    const message = send([`session:${TARGET}`]);
    await followupTick(store, hooks, at(message, 6));
    await followupTick(store, hooks, at(message, 31));
    const notice = notices[0]!;
    const lead = store.registry
      .list(at(message, 31))
      .find((record) => record.session === LEAD)!;
    const inbox = store.mailbox.inbox(recipientOfRecord(lead), at(message, 31));
    expect(inbox.map((entry) => entry.id)).toContain(notice.id);
  });

  it("counts an alias as reached once a session under it was shown the message", async () => {
    const { store, hooks, woken, notices, send, at, recipient } = fleet();
    const message = send(["alias:docs"]);
    store.mailbox.markDelivered(TARGET, [message.id], recipient(TARGET));
    store.registry.upsert(RESTARTED, {
      runtime: "claude",
      pid: process.pid,
      alias: "docs",
    });
    for (const minutes of [6, 31, 40])
      expect(await followupTick(store, hooks, at(message, minutes))).toEqual({
        rewoken: [],
        escalated: [],
      });
    expect(woken).toEqual([]);
    expect(notices).toEqual([]);
    const direct = send([`session:${RESTARTED}`]);
    store.mailbox.markDelivered(TARGET, [direct.id]);
    expect((await followupTick(store, hooks, at(direct, 6))).rewoken).toEqual([
      { id: direct.id, to: RESTARTED },
    ]);
  });

  it("follows up each selector on its own: a role holder's delivery leaves the alias owed", async () => {
    const { store, hooks, notices, send, at, recipient } = fleet();
    const message = send(["alias:docs", "role:orchestrator"]);
    store.mailbox.markDelivered(LEAD, [message.id], recipient(LEAD));
    store.mailbox.ack(LEAD, [message.id], LEAD, recipient(LEAD));
    expect((await followupTick(store, hooks, at(message, 6))).rewoken).toEqual([
      { id: message.id, to: TARGET },
    ]);
    const report = await followupTick(store, hooks, at(message, 31));
    expect(report.escalated).toEqual([
      { id: message.id, to: TARGET, notice: notices[0]!.id },
    ]);
    store.mailbox.sweep(at(message, 601));
    const left = [...store.mailbox.markers()].filter((name) =>
      name.includes(message.id),
    );
    expect(left).toEqual([]);
  });

  it("does not count an acknowledgement by a session the message does not name", async () => {
    const { store, hooks, send, at, recipient } = fleet();
    const message = send(["alias:docs"]);
    store.mailbox.ack(LEAD, [message.id], LEAD, recipient(LEAD));
    expect((await followupTick(store, hooks, at(message, 6))).rewoken).toEqual([
      { id: message.id, to: TARGET },
    ]);
  });

  it("does not count an acknowledgement by a named agent outside any session", async () => {
    const { store, hooks, send, at } = fleet();
    const message = send(["alias:docs"]);
    store.mailbox.ack("@kit", [message.id], undefined, {
      key: "@kit",
      alias: "kit",
      roles: [],
    });
    expect((await followupTick(store, hooks, at(message, 6))).rewoken).toEqual([
      { id: message.id, to: TARGET },
    ]);
  });

  it("stops every follow-up once the operator's shell acknowledges the message", async () => {
    const { store, hooks, send, at } = fleet();
    const message = send(["alias:docs", "role:orchestrator"]);
    store.mailbox.ack("@operator", [message.id]);
    for (const minutes of [6, 31, 40])
      expect(await followupTick(store, hooks, at(message, minutes))).toEqual({
        rewoken: [],
        escalated: [],
      });
    expect(store.mailbox.receipts(message.id).map((row) => row.key)).toEqual([
      "@operator",
    ]);
  });

  it("escalates once when no live session matches the message", async () => {
    const { store, hooks, woken, notices, send, at } = fleet();
    const message = send(["alias:nobody"]);
    const starts: string[] = [];
    const start = () => void starts.push("tick");
    expect(tickIfDue(store, "/w", start, at(message, 10))).toBe(false);
    expect(tickIfDue(store, "/w", start, at(message, 31))).toBe(true);
    const report = await followupTick(store, hooks, at(message, 31));
    expect(report.escalated).toEqual([
      { id: message.id, to: UNMATCHED_KEY, notice: notices[0]!.id },
    ]);
    expect(notices[0]!.subject).toBe(
      "undelivered mail: no live session matches alias:nobody",
    );
    expect(woken).toEqual([]);
    expect(
      (await followupTick(store, hooks, at(message, 45))).escalated,
    ).toEqual([]);
    expect(
      store.mailbox.claimedAt(UNMATCHED_KEY, message.id, "escalated"),
    ).toBe(at(message, 31));
    store.mailbox.sweep(at(message, 601));
    expect(
      store.mailbox.claimedAt(UNMATCHED_KEY, message.id, "escalated"),
    ).toBeUndefined();
  });

  it("gives the claim back when the notice cannot be sent", async () => {
    const { store, hooks, notices, warnings, send, at, events } = fleet();
    const message = send([`session:${TARGET}`]);
    await followupTick(store, hooks, at(message, 6));
    const box = store.mailbox;
    const broken = {
      ...store,
      mailbox: {
        ...box,
        send: () => {
          throw new Error("disk full");
        },
      },
    };
    const failed = await followupTick(broken, hooks, at(message, 31));
    expect(failed.escalated).toEqual([]);
    expect(warnings).toEqual([`could not escalate ${message.id}: disk full`]);
    expect(box.claimedAt(TARGET, message.id, "escalated")).toBeUndefined();
    const retried = await followupTick(store, hooks, at(message, 32));
    expect(retried.escalated).toHaveLength(1);
    expect(notices).toHaveLength(1);
    expect(events(message.id)).toEqual([
      "sent",
      "rewoken",
      "escalate-failed",
      "escalated",
    ]);
  });

  it("skips a recipient its hooks already showed the message to", async () => {
    const { store, hooks, woken, notices, send, at } = fleet();
    const message = send([`session:${TARGET}`]);
    store.mailbox.markDelivered(TARGET, [message.id]);
    expect(await followupTick(store, hooks, at(message, 31))).toEqual({
      rewoken: [],
      escalated: [],
    });
    expect(woken).toEqual([]);
    expect(notices).toEqual([]);
  });

  it("skips messages to all and broadcasts", async () => {
    const { store, hooks, woken, send, at } = fleet();
    const message = send(["all"]);
    store.broadcast.post({ by: "operator", text: "main moved" });
    expect(await followupTick(store, hooks, at(message, 31))).toEqual({
      rewoken: [],
      escalated: [],
    });
    expect(woken).toEqual([]);
  });

  it("escalates without a rewake when wake = false", async () => {
    const { store, hooks, woken, notices, send, at } = fleet({
      ...MAILBOX_ON,
      wake: false,
    });
    const message = send([`session:${TARGET}`]);
    const report = await followupTick(store, hooks, at(message, 31));
    expect(report.rewoken).toEqual([]);
    expect(woken).toEqual([]);
    expect(notices).toHaveLength(1);
  });

  it("never rewakes a message sent without a wake, but still escalates it", async () => {
    const { store, hooks, woken, notices, send, at, events } = fleet();
    const message = send([`session:${TARGET}`], { wake: false });
    expect(store.mailbox.get(message.id)?.wake).toBe(false);
    expect(await followupTick(store, hooks, at(message, 6))).toEqual({
      rewoken: [],
      escalated: [],
    });
    const report = await followupTick(store, hooks, at(message, 31));
    expect(report.rewoken).toEqual([]);
    expect(report.escalated).toHaveLength(1);
    expect(woken).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(events(message.id)).toEqual(["sent", "escalated"]);
  });

  it("does nothing when both steps are 0", async () => {
    const { store, hooks, send, at } = fleet({
      ...MAILBOX_ON,
      rewakeAfter: 0,
      escalateAfter: 0,
    });
    const message = send([`session:${TARGET}`]);
    expect(await followupTick(store, hooks, at(message, 300))).toEqual({
      rewoken: [],
      escalated: [],
    });
  });
});

describe("the hook's follow-up trigger", () => {
  it("starts a tick at most once a minute, and only when old mail waits", () => {
    const { store, send, at } = fleet();
    const starts: string[] = [];
    const start = (_root: string, dir: string) => void starts.push(dir);
    const message = send([`session:${TARGET}`]);
    const first = at(message, 6);
    expect(tickIfDue(store, "/w", start, first)).toBe(true);
    expect(tickIfDue(store, "/w", start, first + 30_000)).toBe(false);
    expect(tickIfDue(store, "/w", start, first + 61_000)).toBe(true);
    expect(starts).toEqual([store.dir, store.dir]);
  });

  it("starts nothing while the mail is fresh or already delivered", () => {
    const { store, send, at } = fleet();
    const starts: string[] = [];
    const start = () => void starts.push("tick");
    const message = send([`session:${TARGET}`]);
    expect(tickIfDue(store, "/w", start, at(message, 1))).toBe(false);
    store.mailbox.markDelivered(TARGET, [message.id]);
    expect(tickIfDue(store, "/w", start, at(message, 10))).toBe(false);
    expect(starts).toEqual([]);
  });

  it("starts nothing once every due step is claimed", async () => {
    const { store, hooks, send, at } = fleet();
    const starts: string[] = [];
    const start = () => void starts.push("tick");
    const message = send([`session:${TARGET}`]);
    await followupTick(store, hooks, at(message, 6));
    await followupTick(store, hooks, at(message, 31));
    expect(store.mailbox.claimedAt(TARGET, message.id, "rewoken")).toBe(
      at(message, 6),
    );
    expect(
      store.mailbox.claimedAt(TARGET, message.id, "escalated"),
    ).toBeDefined();
    expect(tickIfDue(store, "/w", start, at(message, 40))).toBe(false);
    expect(starts).toEqual([]);
  });

  it("starts a tick for the escalation still owed after the rewake", async () => {
    const { store, hooks, send, at } = fleet();
    const starts: string[] = [];
    const start = () => void starts.push("tick");
    const message = send([`session:${TARGET}`]);
    await followupTick(store, hooks, at(message, 6));
    expect(tickIfDue(store, "/w", start, at(message, 10))).toBe(false);
    expect(tickIfDue(store, "/w", start, at(message, 31))).toBe(true);
    expect(starts).toEqual(["tick"]);
  });

  it("waits a full rewake_after after a late rewake before it starts one", async () => {
    const { store, hooks, send, at } = fleet();
    const starts: string[] = [];
    const start = () => void starts.push("tick");
    const message = send([`session:${TARGET}`]);
    await followupTick(store, hooks, at(message, 31));
    expect(tickIfDue(store, "/w", start, at(message, 33))).toBe(false);
    expect(tickIfDue(store, "/w", start, at(message, 37))).toBe(true);
  });

  it("does not even stat the stamp when both steps are off", () => {
    const { store, send, at } = fleet({
      ...MAILBOX_ON,
      rewakeAfter: 0,
      escalateAfter: 0,
    });
    const message = send([`session:${TARGET}`]);
    let due = 0;
    const box = store.mailbox;
    const counted = {
      ...store,
      mailbox: {
        ...box,
        tickDue: (every: number, now?: number) => {
          due += 1;
          return box.tickDue(every, now);
        },
      },
    };
    expect(tickIfDue(counted, "/w", () => undefined, at(message, 60))).toBe(
      false,
    );
    expect(due).toBe(0);
  });
});

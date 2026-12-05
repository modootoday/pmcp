import { describe, expect, it } from "vitest";

import {
  ageOf,
  backlogOf,
  backlogText,
} from "../../src/sessions/mailbox/backlog.js";
import { MAILBOX_ON, scratchStore } from "../hooks/helpers.js";

const KIT = "1234abcd-0000-4000-codex-kit";
const BO = "5678abcd-1111-4000-codex-bo";

describe("unread and unacknowledged mail per session", () => {
  it("counts each session's mail and dates the oldest", () => {
    const store = scratchStore({ mailbox: MAILBOX_ON });
    const kit = store.registry.upsert(KIT, { pid: process.pid })!;
    const first = store.mailbox.send({
      from: { alias: "lead" },
      to: [`session:${KIT}`],
      body: "one",
    });
    const second = store.mailbox.send({
      from: { alias: "lead" },
      to: [`session:${KIT}`],
      body: "two",
    });
    expect(backlogOf(store, kit)).toEqual({
      unread: 2,
      unacked: 2,
      oldestUnreadAt: first.createdAt,
      oldestUnackedAt: first.createdAt,
    });
    store.mailbox.markDelivered(KIT, [first.id]);
    expect(backlogOf(store, kit)).toEqual({
      unread: 1,
      unacked: 2,
      oldestUnreadAt: second.createdAt,
      oldestUnackedAt: first.createdAt,
    });
    store.mailbox.ack(KIT, [first.id, second.id]);
    expect(backlogOf(store, kit)).toEqual({ unread: 0, unacked: 0 });
  });

  it("gives a session with no mail zero counts and no status text", () => {
    const store = scratchStore({ mailbox: MAILBOX_ON });
    store.mailbox.send({ from: {}, to: [`session:${KIT}`], body: "x" });
    const bo = store.registry.upsert(BO, { pid: process.pid })!;
    const backlog = backlogOf(store, bo);
    expect(backlog).toEqual({ unread: 0, unacked: 0 });
    expect(backlogText(backlog)).toBe("");
  });

  it("prints the counts with the age of the oldest", () => {
    const now = Date.parse("2026-12-05T12:00:00Z");
    expect(
      backlogText(
        {
          unread: 1,
          unacked: 3,
          oldestUnreadAt: "2026-12-05T11:15:00Z",
          oldestUnackedAt: "2026-12-03T11:00:00Z",
        },
        now,
      ),
    ).toBe("mail: 1 unread (oldest 45m), 3 unacked (oldest 2d)");
    expect(
      backlogText(
        { unread: 0, unacked: 1, oldestUnackedAt: "2026-12-05T09:00:00Z" },
        now,
      ),
    ).toBe("mail: 1 unacked (oldest 3h)");
    expect(ageOf("2026-12-05T11:59:30Z", now)).toBe("30s");
  });
});

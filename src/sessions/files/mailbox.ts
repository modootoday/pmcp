import {
  appendFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { asArchivedMessage, asMessage } from "../mailbox/format.js";
import {
  ANYONE_KEY,
  isReservedKey,
  reachKeysOf,
} from "../mailbox/reach-keys.js";
import { ackKeyOf, addressedTo, sentBy } from "../mailbox/select.js";
import type {
  ArchivedMessage,
  Mailbox,
  MailboxSettings,
  Message,
  Recipient,
} from "../types.js";
import { auditLinesFor } from "./audit.js";
import { readJson } from "./json.js";
import { markersOf, markerTime, receiptsOf } from "./receipts.js";
import { stampDue } from "./tick-stamp.js";

const ID = /^\d{13}-[0-9a-f]{8}$/u;
const SAFE_KEY = /^[@+]?[\w.-]+$/u;
const ARCHIVE_FILE = /^(\d{4})-(\d{2})\.jsonl$/u;
const DEFAULT_ARCHIVE_DAYS = 30;
const DAY_MS = 86_400_000;

const MARKER_KINDS = ["ack", "delivered", "rewoken", "escalated"] as const;
type MarkerKind = (typeof MARKER_KINDS)[number];

const SAME_BURST_MS = 1000;
let lastCreated = 0;

// Ids sort by creation time, so two messages made in one millisecond by one process would
// swap at random. A clock that jumped back further than a burst starts over.
function nextCreated(): number {
  const now = Date.now();
  const inBurst = now <= lastCreated && lastCreated - now < SAME_BURST_MS;
  lastCreated = inBurst ? lastCreated + 1 : now;
  return lastCreated;
}

export function mailboxPaths(dir: string) {
  return {
    messages: join(dir, "messages"),
    inbox: join(dir, "inbox"),
    archive: join(dir, "archive"),
    audit: join(dir, "messages.jsonl"),
    tick: join(dir, "mailbox-tick.stamp"),
  };
}

// <state>/messages/<id>.json is created once and never rewritten; per-recipient state lives in
// empty markers under <state>/inbox/<key>/, expired messages archive to <state>/archive/YYYY-MM.jsonl,
// and <state>/messages.jsonl is an append-only audit.
export function filesMailbox(dir: string, settings: MailboxSettings): Mailbox {
  const {
    messages,
    inbox,
    archive,
    audit: auditPath,
    tick,
  } = mailboxPaths(dir);
  const archiveDays = settings.archiveDays ?? DEFAULT_ARCHIVE_DAYS;
  const pathOf = (id: string) => join(messages, `${id}.json`);
  const marker = (key: string, id: string, kind: MarkerKind) => {
    if (!SAFE_KEY.test(key) || !ID.test(id))
      throw new Error(`invalid mailbox key ${key} or id ${id}`);
    return join(inbox, key, `${id}.${kind}`);
  };
  const audit = (event: string, fields: Record<string, unknown>) => {
    if (!settings.audit) return;
    const line = { at: new Date().toISOString(), event, ...fields };
    // One small append per event: O_APPEND keeps concurrent lines whole.
    appendFileSync(auditPath, `${JSON.stringify(line)}\n`, {
      mode: 0o600,
    });
  };
  const touch = (path: string) => {
    mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(path, "", { flag: "wx", mode: 0o600 });
      return true;
    } catch {
      return false;
    }
  };
  const get = (id: string) =>
    ID.test(id) ? asMessage(readJson(pathOf(id))) : null;
  const all = (): Message[] =>
    existsSync(messages)
      ? readdirSync(messages)
          .filter((name) => name.endsWith(".json"))
          .map((name) => get(name.slice(0, -5)))
          .filter((message): message is Message => message !== null)
          .sort((a, b) => a.id.localeCompare(b.id))
      : [];
  const live = (now: number) =>
    all().filter((message) => Date.parse(message.expiresAt) > now);
  const acked = (key: string, id: string) => existsSync(marker(key, id, "ack"));
  const ackedFor = (
    recipient: Recipient,
    id: string,
    message?: Message | ArchivedMessage,
  ): boolean => {
    const deskKey = ackKeyOf(recipient);
    if (acked(recipient.key, id)) return true;
    if (deskKey !== recipient.key && acked(deskKey, id)) return true;
    if (message && "ackedBy" in message && Array.isArray(message.ackedBy)) {
      return (
        message.ackedBy.includes(recipient.key) ||
        message.ackedBy.includes(deskKey)
      );
    }
    return false;
  };
  // Marks the selectors that name the recipient, so the follow-up sees them answered.
  const markReach = (
    id: string,
    recipient: Recipient,
    kind: "delivered" | "ack",
  ) => {
    const message = get(id);
    if (!message) return;
    for (const key of reachKeysOf(message, recipient))
      touch(marker(key, id, kind));
  };
  const ackHolders = (id: string): string[] => {
    if (!existsSync(inbox)) return [];
    return readdirSync(inbox)
      .filter((key) => !isReservedKey(key))
      .filter((key) => existsSync(join(inbox, key, `${id}.ack`)))
      .sort();
  };
  const archiveExpired = (message: Message, now: number) => {
    if (archiveDays <= 0) return;
    // Filed under the month it was archived in: retention counts from archiving, not creation.
    const month = new Date(now).toISOString().slice(0, 7);
    const ackedBy = ackHolders(message.id);
    const entry: ArchivedMessage = {
      ...message,
      archivedAt: new Date(now).toISOString(),
      ...(ackedBy.length > 0 ? { ackedBy } : {}),
    };
    mkdirSync(archive, { recursive: true, mode: 0o700 });
    appendFileSync(
      join(archive, `${month}.jsonl`),
      `${JSON.stringify(entry)}\n`,
      {
        mode: 0o600,
      },
    );
  };
  const pruneArchive = (now: number) => {
    if (archiveDays <= 0 || !existsSync(archive)) return;
    const cutoff = now - archiveDays * DAY_MS;
    for (const name of readdirSync(archive)) {
      const match = ARCHIVE_FILE.exec(name);
      if (!match) continue;
      // Passing 1-based month to Date.UTC yields day 1 of the following month (strict upper bound).
      const monthEnd = Date.UTC(Number(match[1]), Number(match[2]), 1);
      if (monthEnd <= cutoff) rmSync(join(archive, name), { force: true });
    }
  };
  const readArchive = (): ArchivedMessage[] => {
    if (!existsSync(archive)) return [];
    const byId = new Map<string, ArchivedMessage>();
    const files = readdirSync(archive)
      .filter((name) => ARCHIVE_FILE.test(name))
      .sort();
    for (const name of files) {
      let raw = "";
      try {
        raw = readFileSync(join(archive, name), "utf8");
      } catch {
        continue;
      }
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        try {
          const parsed = asArchivedMessage(JSON.parse(line));
          if (parsed) byId.set(parsed.id, parsed);
        } catch {
          // Ignore partial or malformed lines so one bad record never hides history.
        }
      }
    }
    return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  };
  const stored = (): (Message | ArchivedMessage)[] => {
    const byId = new Map<string, Message | ArchivedMessage>();
    for (const entry of readArchive()) byId.set(entry.id, entry);
    for (const message of all()) byId.set(message.id, message);
    return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  };
  const find = (id: string): Message | ArchivedMessage | null => {
    if (!ID.test(id)) return null;
    return get(id) ?? readArchive().find((entry) => entry.id === id) ?? null;
  };
  const remove = (message: Message, event: string) => {
    rmSync(pathOf(message.id), { force: true });
    if (existsSync(inbox))
      for (const key of readdirSync(inbox))
        for (const kind of MARKER_KINDS)
          rmSync(join(inbox, key, `${message.id}.${kind}`), { force: true });
    audit(event, { id: message.id });
  };

  return {
    settings,
    send(input) {
      mkdirSync(messages, { recursive: true, mode: 0o700 });
      const created = nextCreated();
      const ttl = input.ttlMinutes ?? settings.ttlMinutes;
      for (let attempt = 0; ; attempt += 1) {
        if (attempt === 8)
          throw new Error(`could not create a message in ${messages}`);
        const id = `${created}-${Math.random().toString(16).slice(2, 10).padEnd(8, "0")}`;
        const message: Message = {
          id,
          from: input.from,
          to: [...input.to],
          ...(input.subject ? { subject: input.subject } : {}),
          body: input.body,
          createdAt: new Date(created).toISOString(),
          expiresAt: new Date(created + ttl * 60_000).toISOString(),
          ...(input.replyTo ? { replyTo: input.replyTo } : {}),
          once: input.once === true,
          ...(input.broadcastId ? { broadcastId: input.broadcastId } : {}),
          ...(input.wake === false ? { wake: false as const } : {}),
          ...(input.kind ? { kind: input.kind } : {}),
        };
        const temporary = `${pathOf(id)}.${process.pid}.tmp`;
        writeFileSync(temporary, `${JSON.stringify(message, null, 2)}\n`, {
          mode: 0o600,
        });
        try {
          // link refuses an existing name, so a message file is never replaced.
          linkSync(temporary, pathOf(id));
        } catch {
          continue;
        } finally {
          unlinkSync(temporary);
        }
        audit("sent", { id, from: input.from, to: message.to });
        return message;
      }
    },
    get,
    find,
    list: (now = Date.now()) => live(now),
    stored,
    inbox: (recipient, now = Date.now()) =>
      live(now).filter(
        (message) =>
          addressedTo(message, recipient) &&
          !sentBy(message, recipient) &&
          !ackedFor(recipient, message.id),
      ),
    delivered: (key, id) => existsSync(marker(key, id, "delivered")),
    markDelivered(key, ids, recipient) {
      for (const id of ids) {
        if (touch(marker(key, id, "delivered")))
          audit("delivered", { id, to: key });
        if (recipient) markReach(id, recipient, "delivered");
      }
    },
    acked,
    ackedFor,
    ack(key, ids, session, recipient) {
      const done = ids.filter((id) => get(id) !== null);
      for (const id of done) {
        if (touch(marker(key, id, "ack")))
          audit("acked", { id, by: key, ...(session ? { session } : {}) });
        if (!session && !recipient) touch(marker(ANYONE_KEY, id, "ack"));
        if (session && recipient) markReach(id, recipient, "ack");
      }
      return done;
    },
    receipts: (id) => (ID.test(id) ? receiptsOf(inbox, id) : []),
    readSince(recipient, since, now = Date.now()) {
      const deskKey = ackKeyOf(recipient);
      const readAt = (id: string) =>
        markerTime(marker(recipient.key, id, "ack")) ??
        markerTime(marker(deskKey, id, "ack"));
      return live(now).filter(
        (message) =>
          addressedTo(message, recipient) &&
          !sentBy(message, recipient) &&
          (readAt(message.id) ?? -1) >= since,
      );
    },
    withdraw(match) {
      const gone = all().filter(match);
      for (const message of gone) remove(message, "withdrawn");
      return gone.length;
    },
    sweep(now = Date.now()) {
      const expired = all().filter(
        (message) => Date.parse(message.expiresAt) <= now,
      );
      for (const message of expired) {
        archiveExpired(message, now);
        remove(message, "expired");
      }
      pruneArchive(now);
      return expired.length;
    },
    record: (event, fields) => audit(event, fields),
    history: (ids) => auditLinesFor(auditPath, ids),
    claim(key, id, event, at) {
      const path = marker(key, id, event);
      if (!touch(path)) return false;
      if (at !== undefined) utimesSync(path, at / 1000, at / 1000);
      return true;
    },
    claimedAt(key, id, event) {
      const at = markerTime(marker(key, id, event));
      if (at === undefined) return undefined;
      // utimes takes seconds, so the claim time comes back a fraction of a millisecond off.
      return Math.round(at);
    },
    unclaim: (key, id, event) =>
      rmSync(marker(key, id, event), { force: true }),
    markers: () => markersOf(inbox),
    tickDue: (everyMs, now = Date.now()) => stampDue(tick, everyMs, now),
  };
}

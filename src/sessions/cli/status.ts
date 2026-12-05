import { homedir } from "node:os";

import type { CommandContext } from "../../cli/command.js";
import { currentHooks, restartNotes } from "../hook-freshness.js";
import { backlogOf, backlogText } from "../mailbox/backlog.js";
import { sessionSnapshot } from "../snapshot.js";
import { statusLines } from "../status.js";
import type { LiveRecord } from "../types.js";
import { wakeableBy } from "../wake/probe.js";
import { storeFrom } from "./verbs.js";

export function status(context: CommandContext): number {
  const { store, leases, root } = storeFrom(context);
  const current = currentHooks(root);
  const home = context.env["HOME"] ?? homedir();
  const wakeable = (record: LiveRecord) =>
    wakeableBy(record, { home, env: context.env });
  const mailbox = store.mailbox.settings.enabled;
  const now = Date.now();
  if (context.args.flags.has("json")) {
    const records = store.registry.list();
    const live = records.filter((record) => record.live);
    const restart = restartNotes(records, current);
    const wake = Object.fromEntries(
      live.map((record) => [record.session, wakeable(record)]),
    );
    const mail = mailbox
      ? {
          mail: Object.fromEntries(
            live.map((record) => [
              record.session,
              backlogOf(store, record, now),
            ]),
          ),
        }
      : {};
    context.ui.data(
      JSON.stringify({
        ...sessionSnapshot(store, leases),
        restart,
        wake,
        ...mail,
      }) + "\n",
    );
    return 0;
  }
  const mail = mailbox
    ? (record: LiveRecord) => backlogText(backlogOf(store, record, now), now)
    : undefined;
  const lines = statusLines(
    store,
    context.cwd,
    leases,
    current,
    wakeable,
    mail,
  );
  context.ui.results.records(lines);
  if (lines.length === 0) context.ui.results.line("no live sessions");
  return 0;
}

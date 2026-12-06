import { homedir } from "node:os";

import type { CommandContext } from "../../cli/command.js";
import { followupTick, UNMATCHED_KEY } from "../mailbox/followup.js";
import { wakeWanted } from "../mailbox/wake-default.js";
import { pmcpCommand } from "../projector-cli.js";
import { wakeRecipients, wakeSession } from "../wake/index.js";
import type { WakeEnv } from "../wake/types.js";
import { mailboxOf } from "./mailbox.js";
import { storeFrom } from "./verbs.js";

const NO_ASK = { wake: false, noWake: false } as const;

function missedBy(key: string): string {
  if (key === UNMATCHED_KEY) return "no live session matches it";
  return `not delivered to ${key.slice(0, 8)}`;
}

// pmcp sessions tick: one follow-up pass over undelivered direct mail, for a host timer or
// started in the background by the hooks.
export async function tick(context: CommandContext): Promise<number> {
  const store = mailboxOf(context);
  const wakeEnv: WakeEnv = {
    home: context.env["HOME"] ?? homedir(),
    env: context.env,
    pmcp: pmcpCommand(storeFrom(context).root, store.dir, context.env["PATH"]),
  };
  const report = await followupTick(store, {
    wake: (message, record) => wakeSession(store, message, record, wakeEnv),
    wakeAll: async (notice) => {
      if (!wakeWanted(notice.to, NO_ASK, store.mailbox.settings)) return [];
      return wakeRecipients(store, notice, wakeEnv);
    },
    warn: (text) => context.ui.warn(text),
  });
  if (context.args.flags.has("json")) {
    context.ui.data(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
  }
  for (const entry of report.rewoken)
    context.ui.results.line(`rewoken ${entry.to.slice(0, 8)} for ${entry.id}`);
  for (const entry of report.escalated)
    context.ui.results.line(
      `escalated ${entry.id} (${missedBy(entry.to)}) as ${entry.notice}`,
    );
  if (report.rewoken.length + report.escalated.length === 0)
    context.ui.results.line("nothing to follow up");
  return 0;
}

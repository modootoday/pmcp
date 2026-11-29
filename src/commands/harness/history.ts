import { ArgumentError, type CommandContext } from "../../cli/command.js";
import { ContinuityJournal } from "../../harness/continuity/journal.js";
import { archiveContinuityHistory } from "../../harness/continuity/history-archive.js";
import { openContinuityHistory } from "../../harness/continuity/open-history.js";
import { runtimeIdOf } from "../../runtime/ids.js";
import {
  HISTORY_RUNTIMES,
  importContinuityHistory,
} from "../../harness/continuity/import-history.js";

export async function runHistory(context: CommandContext): Promise<number> {
  if (
    ["switch", "status", "cancel-switch"].includes(
      context.args.positional[1] ?? "",
    )
  ) {
    const { runHistorySwitch } = await import("./history-switch.js");
    return runHistorySwitch(context);
  }
  if (context.args.positional[1] === "wake-open") {
    const rest = context.args.positional.slice(2);
    const maybeRuntime = runtimeIdOf(rest[0] ?? "");
    const explicit =
      maybeRuntime === "codex" ||
      maybeRuntime === "antigravity" ||
      maybeRuntime === "claude"
        ? maybeRuntime
        : null;
    const runtime = explicit ?? "codex";
    const [archive, socket, model, ...extra] = explicit ? rest.slice(1) : rest;
    if (!archive || !socket || extra.length) {
      throw new ArgumentError(
        "Usage: pmcp harness history wake-open [codex|antigravity|claude] <archive> <socket> [model] [--name <name>] [--detach]",
      );
    }
    const { openWakeableHistory } =
      await import("../../harness/continuity/open-wakeable.js");
    return openWakeableHistory(runtime, archive, socket, model, {
      name: context.args.options.get("name")?.at(-1),
      detach: context.args.flags.has("detach"),
    });
  }
  if (context.args.positional[1] === "swap") {
    const [, , previousId, runtimeName, archive, socket, model, ...extra] =
      context.args.positional;
    const normalized = runtimeIdOf(runtimeName ?? "");
    const runtime =
      normalized === "codex" ||
      normalized === "antigravity" ||
      normalized === "claude"
        ? normalized
        : null;
    if (!previousId || !runtime || !archive || !socket || extra.length) {
      throw new ArgumentError(
        "Usage: pmcp harness history swap <pty-session> <codex|antigravity|claude> <archive> <socket> [model] [--name <name>] [--detach]",
      );
    }
    const { swapWakeableHistory } =
      await import("../../harness/continuity/open-wakeable.js");
    const result = await swapWakeableHistory(
      previousId,
      runtime,
      archive,
      socket,
      model,
      {
        name: context.args.options.get("name")?.at(-1),
        detach: context.args.flags.has("detach"),
      },
    );
    if (context.args.flags.has("detach")) {
      context.ui.data(`${JSON.stringify(result)}\n`);
      return 0;
    }
    return result.exitCode ?? 0;
  }
  if (context.args.positional[1] === "open") {
    const [, , runtimeName, archive, ...extra] = context.args.positional;
    const runtime = HISTORY_RUNTIMES.find(
      (entry) => entry === runtimeIdOf(runtimeName ?? ""),
    );
    if (!runtime || !archive || extra.length) {
      throw new ArgumentError(
        "Usage: pmcp harness history open <runtime> <archive>",
      );
    }
    return openContinuityHistory(runtime, archive);
  }
  if (context.args.positional[1] === "archive") {
    const [, , runtimeName, sessionId, source, archive, worktree, ...extra] =
      context.args.positional;
    const runtime = HISTORY_RUNTIMES.find(
      (entry) => entry === runtimeIdOf(runtimeName ?? ""),
    );
    if (
      !runtime ||
      !sessionId ||
      !source ||
      !archive ||
      !worktree ||
      extra.length
    ) {
      throw new ArgumentError(
        "Usage: pmcp harness history archive <runtime> <session-id> <source> <archive> <worktree>",
      );
    }
    const result = await archiveContinuityHistory({
      runtime,
      sessionId,
      source,
      archive,
      worktree,
    });
    context.ui.data(
      `${JSON.stringify({ ok: true, sessionId, archive, ...result })}\n`,
    );
    return 0;
  }
  const [, verb, runtimeName, source, database, worktreePath, ...extra] =
    context.args.positional;
  const normalized = runtimeIdOf(runtimeName ?? "");
  const runtime = HISTORY_RUNTIMES.find((entry) => entry === normalized);
  if (
    verb !== "import" ||
    !runtime ||
    !source ||
    !database ||
    !worktreePath ||
    extra.length
  ) {
    throw new ArgumentError(
      `Usage: pmcp harness history import <${HISTORY_RUNTIMES.join("|")}> <source> <database> <worktree>`,
    );
  }
  const journal = await ContinuityJournal.open(database);
  try {
    const result = await importContinuityHistory(journal, {
      runtime,
      source,
      worktreePath,
    });
    context.ui.data(`${JSON.stringify({ ok: true, ...result })}\n`);
    return 0;
  } finally {
    journal.close();
  }
}

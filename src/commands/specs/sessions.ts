import type { CommandSpec } from "../../cli/command.js";
import { jsonOption, configOption } from "../options/common.js";

export const SESSION_VERBS = [
  "status",
  "pause",
  "resume",
  "broadcast",
  "unbroadcast",
  "sweep",
  "send",
  "inbox",
  "ack",
  "reply",
  "sent",
  "tick",
] as const;

// Verbs that print data and so accept --json.
export const JSON_VERBS: readonly string[] = [
  "status",
  "send",
  "inbox",
  "ack",
  "reply",
  "sent",
  "tick",
];

export const sessionsSpec: CommandSpec = {
  name: "sessions",
  examples: [
    "pmcp sessions",
    'pmcp sessions broadcast "main moved; rebase before delivering"',
  ],
  subcommands: [
    {
      name: "status",
      describe: "Live sessions, pause, broadcasts and leases",
      usage: "pmcp sessions [status] [--json]",
      options: ["config", "json"],
      examples: ["pmcp sessions status --json"],
    },
    {
      name: "pause",
      describe: "Refuse edits in every other session until resume",
      usage: "pmcp sessions pause <reason> [--by <name>]",
      options: ["by", "config"],
      examples: ['pmcp sessions pause "release freeze"'],
    },
    {
      name: "resume",
      describe: "Lift the pause",
      usage: "pmcp sessions resume",
      options: ["config"],
      examples: ["pmcp sessions resume"],
    },
    {
      name: "broadcast",
      describe: "Deliver a note once to every session",
      usage: "pmcp sessions broadcast <text> [--by <name>]",
      options: ["by", "config"],
      examples: ['pmcp sessions broadcast "main moved"'],
    },
    {
      name: "unbroadcast",
      describe: "Withdraw the broadcasts",
      usage: "pmcp sessions unbroadcast",
      options: ["config"],
      examples: ["pmcp sessions unbroadcast"],
    },
    {
      name: "sweep",
      describe: "Remove records whose process is gone",
      usage: "pmcp sessions sweep",
      options: ["config"],
      examples: ["pmcp sessions sweep"],
    },
    {
      name: "send",
      describe: "Send a message to sessions",
      usage:
        "pmcp sessions send --to <selector> [--to <selector>...] [--subject <s>] [--ttl <minutes>] [--once] [--wake | --no-wake] [--reply-to <id>] <body|->",
      options: [
        "to",
        "subject",
        "ttl",
        "once",
        "wake",
        "no-wake",
        "reply-to",
        "by",
        "session",
        "config",
        "json",
      ],
      examples: [
        'pmcp sessions send --to role:reviewer --subject review "please look at 4f92"',
      ],
    },
    {
      name: "inbox",
      describe:
        "List your messages (read-only; never acknowledges or consumes them)",
      usage:
        "pmcp sessions inbox [--history | --sent | --thread <id> | --all] [--limit <n>] [--session <id>] [--by <name>] [--json]",
      options: [
        "history",
        "sent",
        "thread",
        "all",
        "limit",
        "session",
        "by",
        "config",
        "json",
      ],
      examples: [
        "pmcp sessions inbox",
        "pmcp sessions inbox --history --limit 20",
        "pmcp sessions inbox --sent",
        "pmcp sessions inbox --thread <id>",
      ],
    },
    {
      name: "ack",
      describe: "Acknowledge messages by id",
      usage: "pmcp sessions ack <id>... [--session <id>]",
      options: ["session", "config", "json"],
      examples: ["pmcp sessions ack 01J9Z"],
    },
    {
      name: "reply",
      describe: "Answer a message",
      usage: "pmcp sessions reply <id> <body|->",
      options: ["session", "by", "config", "json"],
      examples: ['pmcp sessions reply 01J9Z "done"'],
    },
    {
      name: "sent",
      describe:
        "Where each recipient is with the messages you sent: queued, woken, delivered or acked",
      usage:
        "pmcp sessions sent [<id>] [--limit <n>] [--session <id>] [--by <name>] [--json]",
      options: ["limit", "session", "by", "config", "json"],
      examples: ["pmcp sessions sent", "pmcp sessions sent 01J9Z --json"],
    },
    {
      name: "tick",
      describe: "Follow up undelivered direct mail once",
      usage: "pmcp sessions tick [--json]",
      options: ["config", "json"],
      examples: ["pmcp sessions tick"],
    },
  ],
  defaultSubcommand: "status",
  describe:
    "Show and coordinate the live sessions of this workspace: pause, broadcast, sweep",
  usage: "pmcp sessions [<subcommand>] [options]",
  options: [
    jsonOption,
    configOption,
    {
      name: "by",
      describe:
        "Who pauses, broadcasts or sends; that session is exempt. Default: the agent session this runs in; operator only from the operator's terminal.",
      placeholder: "<name>",
    },
    {
      name: "to",
      describe:
        "Message recipients: all, session:<id>, alias:<name>, role:<name> or worktree:<path> (desk:<path> also works), or a session id as status prints it. Repeatable.",
      placeholder: "<selector>",
      repeat: true,
    },
    { name: "subject", describe: "Message subject.", placeholder: "<text>" },
    {
      name: "ttl",
      describe:
        "Minutes until the message expires; default [sessions.mailbox] ttl_minutes.",
      placeholder: "<minutes>",
    },
    {
      name: "once",
      describe: "Mark the message a one-time request, not a standing rule.",
      boolean: true,
    },
    {
      name: "wake",
      describe:
        "Also wake for a message to all, or despite [sessions.mailbox] wake = false. A message to named recipients wakes them by default.",
      boolean: true,
    },
    {
      name: "no-wake",
      describe:
        "Do not start a turn in idle recipients; the mail waits for their next event.",
      boolean: true,
    },
    {
      name: "reply-to",
      describe: "The message this one answers.",
      placeholder: "<id>",
    },
    {
      name: "session",
      describe:
        "Whose inbox: the session id that reads, sends or acknowledges.",
      placeholder: "<id>",
    },
    {
      name: "all",
      describe: "List every unexpired message, not only yours (read-only).",
      boolean: true,
    },
    {
      name: "history",
      describe: "Include acknowledged messages addressed to you (read-only).",
      boolean: true,
    },
    {
      name: "sent",
      describe: "List messages sent by you (read-only).",
      boolean: true,
    },
    {
      name: "thread",
      describe: "Show the reply thread containing this message id (read-only).",
      placeholder: "<id>",
    },
    {
      name: "limit",
      describe: "Show at most the latest N messages.",
      placeholder: "<n>",
    },
  ],
};

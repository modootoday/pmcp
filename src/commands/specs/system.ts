import type { CommandSpec } from "../../cli/command.js";
import { configOption, dryRunOption } from "../options/common.js";

export const systemSpec: CommandSpec = {
  name: "system",
  examples: [
    "pmcp system render --out ./system-tier",
    "sudo pmcp system install ./system-tier --dry-run",
    "sudo pmcp system install ./system-tier --expect <digest>",
  ],
  subcommands: [
    {
      name: "render",
      describe:
        "Write the system tier from [system] under a directory, changing nothing on the host",
      usage: "pmcp system render --out <dir> [--config <file>]",
      options: ["out", "config"],
      examples: ["pmcp system render --out ./system-tier"],
    },
    {
      name: "install",
      describe:
        "As root, show the diff and write a rendered system tier into /etc",
      usage:
        "pmcp system install <dir> --expect <digest> [--dry-run] [--root <dir>]",
      options: ["expect", "dry-run", "root"],
      examples: ["sudo pmcp system install ./system-tier --expect <digest>"],
    },
  ],
  describe:
    "The root-owned guard floor: managed hooks for Claude Code and Codex that a session cannot turn off",
  usage:
    "pmcp system render --out <dir> [--config <file>] | pmcp system install <dir> --expect <digest> [--dry-run] [--root <dir>]",
  options: [
    configOption,
    {
      name: "out",
      describe: "render: the directory to write under, mirroring /etc.",
      placeholder: "<dir>",
    },
    {
      name: "expect",
      describe:
        "install: the digest pmcp system render printed; install refuses a render that differs.",
      placeholder: "<digest>",
    },
    dryRunOption("install: show the diff and write nothing."),
    {
      name: "root",
      describe:
        "install: the host root to write under (default /), for an image or chroot build.",
      placeholder: "<dir>",
    },
  ],
};

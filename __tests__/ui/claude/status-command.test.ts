import { describe, expect, it } from "vitest";

import { ConfigError } from "../../../src/config.js";
import { readUiClaude } from "../../../src/project/ui-claude.js";
import {
  NOTE_MAX,
  noteOf,
  parseUiSettings,
} from "../../../src/ui/claude/reader/index.js";

const declare = (claude: object) =>
  readUiClaude("pmcp.toml", { claude }, true, ".worktrees");

describe("[ui.claude] status_command", () => {
  it("projects a command given as a list of words and nothing when absent", () => {
    const command = ["node", "scripts/status-line.mjs"];
    expect(declare({ status_command: command })?.statusCommand).toEqual(
      command,
    );
    expect(declare({ commands: false })).not.toHaveProperty("statusCommand");
  });

  it("refuses a shell line, an empty list and an empty word", () => {
    for (const value of ["node status.mjs", [], ["node", ""], [1]])
      expect(() => declare({ status_command: value })).toThrow(ConfigError);
  });

  it("reaches the mod only as a list of words", () => {
    const settings = {
      sessionsPane: true,
      statusBand: true,
      commands: true,
      holdForeignEdits: true,
    };
    const read = (statusCommand: unknown) =>
      parseUiSettings(JSON.stringify({ ...settings, statusCommand }), "/r");
    expect(read(["node", "s.mjs"])?.statusCommand).toEqual(["node", "s.mjs"]);
    expect(read("node s.mjs")).toBeNull();
    expect(read([])).toBeNull();
  });
});

describe("the line a status command adds to the band", () => {
  it("is the first line that says something, as one plain line", () => {
    expect(noteOf("\n  deploy  in\tprogress \nsecond line\n")).toBe(
      "deploy in progress",
    );
    expect(noteOf("")).toBe("");
    expect(noteOf("\n \n")).toBe("");
  });

  it("carries no escape sequence or control character into the terminal", () => {
    const line = noteOf("\u001b[31mred\u001b[0m \u0007bell\u009b2J end");
    expect(line).toBe("red bell 2J end");
  });

  it("is cut to the band's length", () => {
    const line = noteOf("x".repeat(NOTE_MAX * 2));
    expect(line).toHaveLength(NOTE_MAX);
    expect(line.endsWith("…")).toBe(true);
  });
});

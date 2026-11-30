import { runCli } from "./host";
import { refresh } from "./snapshot";
import { PANE_ID, state } from "./state";

// pmcp sessions pause is the operator's and refuses inside a session; the person typing
// the slash command is that operator, so the mod writes the pause the hooks read.
async function writePause($: any, value: object): Promise<void> {
  const path = state.pauseFile;
  await $.process.run(["mkdir", "-p", path.slice(0, path.lastIndexOf("/"))]);
  await $.fs.write(path, `${JSON.stringify(value, null, 2)}\n`);
}

// Broadcasts go through the CLI, which keeps the history and mails every session.
async function sessions($: any, args: string[]): Promise<string> {
  const answer = await runCli($, state.cli, state.root, ["sessions", ...args]);
  if (answer.ok) return "";
  return (answer.stderr || answer.stdout).trim() || "pmcp did not answer";
}

async function togglePane($: any): Promise<{ text: string }> {
  if (!state.settings?.sessionsPane)
    return { text: "The sessions pane is off in [ui.claude]." };
  if (state.isOpen) {
    await $.ui.close({ id: PANE_ID });
    state.isOpen = false;
    await refresh($);
    return { text: "Sessions pane closed." };
  }
  await $.ui.open({ id: PANE_ID, title: "Sessions" });
  state.isOpen = true;
  await refresh($);
  return { text: `${state.snapshot.records.length} live session(s).` };
}

export async function runCommand(
  $: any,
  args: string,
): Promise<{ text: string }> {
  if (!state.settings) return { text: "The pmcp mod has not started yet." };
  const [verb = "", ...words] = args.trim().split(/\s+/);
  const since = new Date().toISOString();
  if (verb === "pause") {
    const reason = words.join(" ");
    if (!reason) return { text: "Usage: /pmcp pause <reason>" };
    await writePause($, { by: state.self, reason, since });
    await refresh($);
    return {
      text: `Paused: ${reason}. Other sessions' edits and mutating commands are refused until /pmcp resume.`,
    };
  }
  if (verb === "resume") {
    await $.process.run(["rm", "-f", state.pauseFile]);
    await refresh($);
    return { text: "Resumed." };
  }
  if (verb === "broadcast") {
    const text = words.join(" ");
    if (!text) return { text: "Usage: /pmcp broadcast <text>" };
    const refusal = await sessions($, ["broadcast", "--by", state.self, text]);
    if (refusal) return { text: `Broadcast not sent: ${refusal}` };
    await refresh($);
    return {
      text: "Broadcast sent; every other session sees it at its next prompt.",
    };
  }
  if (verb === "unbroadcast") {
    const refusal = await sessions($, ["unbroadcast"]);
    if (refusal) return { text: `Broadcasts not withdrawn: ${refusal}` };
    await refresh($);
    return { text: "Broadcast cleared." };
  }
  return togglePane($);
}

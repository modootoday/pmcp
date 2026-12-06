import { spawn } from "node:child_process";

import { projectingCli } from "../projector-cli.js";

// Starts pmcp sessions tick in the background and returns at once. In the hook bundle the
// child_process import is a lazy shim, so this costs nothing until a tick is due.
export function startTick(root: string, stateDir: string): void {
  const cli = projectingCli(root, stateDir);
  const command = cli ? process.execPath : "pmcp";
  const args = [...(cli ? [cli] : []), "sessions", "tick"];
  try {
    const child = spawn(command, args, {
      cwd: root,
      detached: true,
      stdio: "ignore",
    });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // A tick that cannot start waits for the next due hook or the host timer.
  }
}

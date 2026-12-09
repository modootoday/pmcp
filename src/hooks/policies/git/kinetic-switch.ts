import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import { kineticSwitch } from "../../shell/arks.js";
import { gitCall, gitProgram } from "../../shell/classify.js";
import { realSteps, shellCall } from "../_shared.js";
import { noOptions, pass, type Policy } from "../types.js";

function switchingCommand(argv: readonly string[]) {
  if (gitProgram(argv[0]) !== "arks") return null;
  const call = gitCall(argv);
  const when = kineticSwitch(call.sub, call.next, argv.slice(call.at + 1));
  if (!when) return null;
  const command = call.next
    ? `arks ${call.sub} ${call.next}`
    : `arks ${call.sub}`;
  return { command, when, dir: call.dir };
}

export const kineticSwitchGuard: Policy<object> = {
  id: "git.kinetic_switch",
  events: ["before_tool"],
  tools: ["shell"],
  fail: "closed",
  defaultMode: "deny",
  options: noOptions,
  evaluate(input, ctx) {
    const call = shellCall(input);
    if (!call) return pass;
    for (const step of realSteps(call.steps)) {
      const found = switchingCommand(step.argv);
      if (!found) continue;
      const target = resolve(input.cwd, step.dir, found.dir);
      const trees = ctx.git.worktrees(target);
      // A repository without linked worktrees has no one else to affect.
      if (trees.length < 2) continue;
      const main = trees[0]!.path;
      if (
        found.when === "when off" &&
        existsSync(join(main, ".git/arks/kinetic"))
      )
        continue;
      return {
        verdict: "deny",
        reason: `${found.command} switches Kinetic for the whole repository: the shared .git/config and every worktree beside this one. Ask the operator to switch it by hand.`,
      };
    }
    return pass;
  },
};

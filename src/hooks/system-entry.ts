// The system-tier hook, installed as /etc/pmcp/hook.mjs and run by the runtimes' managed settings.
// It reads the floor beside itself, adds a verified project policy that may only make it
// stricter, and refuses a tool call it cannot judge.

import { join } from "node:path";

import { NEUTRAL_EVENTS, type NeutralEvent } from "./contract.js";
import { dispatch } from "./dispatch.js";
import { hookLogger } from "./entry/logger.js";
import { readStdin, writeStdout } from "./entry/stdin.js";
import { gitProbe } from "./policies/git-probe.js";
import { guestFor, runtime } from "./runtimes/index.js";
import { readFloor, SYSTEM_POLICY_NAME } from "./system-entry/floor.js";
import { mergePolicies } from "./system-entry/merge.js";
import { projectPolicy } from "./system-entry/project.js";
import { createFilesStore } from "../sessions/files-store.js";
import { leaseFilesFor, pauseFileFor } from "../sessions/lease-files.js";
import { projectStateDir } from "../sessions/state-dir.js";

export async function systemMain(
  argv: readonly string[],
  policyFile: string,
): Promise<number> {
  const projected = runtime(argv[0] ?? "");
  const event = argv[1] as NeutralEvent;
  if (
    !projected ||
    !NEUTRAL_EVENTS.includes(event) ||
    !projected.nativeEvent(event)
  ) {
    process.stderr.write("usage: hook.mjs <runtime> <event>\n");
    return 2;
  }
  let adapter = projected;
  const pass = () => {
    if (adapter.silent) writeStdout(adapter.silent(event));
    return 0;
  };
  try {
    const floor = readFloor(policyFile);
    const payload: unknown = JSON.parse(readStdin() || "{}");
    adapter = guestFor(projected, payload, floor.targets);
    if (!floor.targets.includes(adapter.id)) return pass();
    const native = adapter.nativeEvent(event);
    if (!native) return pass();
    const probe = adapter.normalize(native, payload, process.cwd());
    if (!probe) return pass();
    const found = projectPolicy(probe.cwd);
    const compiled = mergePolicies(floor, found.policy);
    const input = adapter.normalize(native, payload, found.root);
    if (!input) return pass();
    const log = hookLogger(found.root, compiled, adapter.id, event).child({
      session: input.session.id,
      component: "hooks.system",
    });
    if (found.problem)
      log.warn("project policy not used; the system floor applies", {
        problem: found.problem,
      });
    const stateDir = projectStateDir(found.root, compiled.stateDir);
    const pauseFile = pauseFileFor(
      found.root,
      stateDir,
      compiled.sessions.pauseFile,
      compiled.sessions.gate,
      process.env,
    );
    const store = createFilesStore(stateDir, {
      ...compiled.sessions,
      leaseFiles: leaseFilesFor(
        found.root,
        stateDir,
        compiled.sessions.leaseFiles,
        compiled.sessions.gate,
        process.env,
      ),
      ...(pauseFile ? { pauseFile } : {}),
    });
    const decision = await dispatch(input, compiled, {
      log,
      git: gitProbe,
      store,
      ...(compiled.policySha256 ? { policySha256: compiled.policySha256 } : {}),
      now: () => performance.now(),
    });
    const out = adapter.render(input, decision);
    writeStdout(out.stdout);
    return out.exitCode;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Only a tool call is a gate; a refused Stop or session start would trap the session.
    if (event !== "before_tool") {
      process.stderr.write(`pmcp system hook: ${message}\n`);
      return pass();
    }
    process.stderr.write(
      `pmcp system hook could not judge this call and refused it: ${message}\n`,
    );
    return 2;
  }
}

process.exitCode = await systemMain(
  process.argv.slice(2),
  join(import.meta.dirname, SYSTEM_POLICY_NAME),
);

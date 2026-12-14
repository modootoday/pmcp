// Shared by the runtimes whose hooks find the project themselves. The command walks up from the
// hook process's real directory with cd and $(pwd -P) and names no shell variable: an inherited
// $PWD can be stale, and Gemini expands $NAME from its own environment when it loads settings.json,
// which would bake the launch directory into the command and its trusted-hook identity.
// start: a directory the runtime names for its project, tried before the hook's own directory.
// failClosed: a hook that cannot start exits 2, which the runtime reads as a refusal.
export function climbCommand(
  run: string,
  missing?: string,
  start?: string,
  failClosed = false,
): string {
  const skip = `echo "pmcp: no pmcp.toml or projected hooks at or above $(pwd -P); hook skipped" >&2`;
  const from = start ? `cd ${start} 2>/dev/null; ` : "";
  // A projected bundle runs without pmcp.toml, so moving the config away does not skip it.
  const absent = `[ ! -f pmcp.toml ] && [ ! -f ${HOOK_PATH} ]`;
  const found = `[ -f pmcp.toml ] || [ -f ${HOOK_PATH} ]`;
  const launch = failClosed ? `${run} || exit 2; exit 0` : `exec ${run}`;
  return (
    `${from}cd "$(pwd -P)" && while ${absent} && [ "$(pwd)" != / ]; do cd ..; done; ` +
    `if ${found}; then ${launch}; fi; ${skip}` +
    (missing ? `; ${missing}` : "")
  );
}

export const HOOK_PATH = ".agents/pmcp-hooks/hook.mjs";

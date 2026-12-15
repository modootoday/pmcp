// Shared by the runtimes whose hooks find the project themselves. The command walks up from the
// hook process's real directory with cd and $(pwd -P) and names no shell variable: an inherited
// $PWD can be stale, and Gemini expands $NAME from its own environment when it loads settings.json,
// which would bake the launch directory into the command and its trusted-hook identity.
// start: a directory the runtime names for its project, tried before the hook's own directory.
// failClosed: a hook that cannot start exits 2, which the runtime reads as a refusal.
// marker: the file the hook runs; the walk stops at the first directory that holds it.
export function climbCommand(
  run: string,
  missing?: string,
  start?: string,
  failClosed = false,
  marker = HOOK_PATH,
): string {
  const skip = `echo "pmcp: no projected hooks at or above the working directory; hook skipped" >&2`;
  const from = start ? `cd ${start} 2>/dev/null; ` : "";
  // A nested pmcp.toml without a bundle is passed by; a lock that lists the marker while the
  // file is gone means the bundle was removed, which refuses the call instead of skipping it.
  const removed = failClosed
    ? `echo "pmcp: ${marker} is gone from $(pwd -P) though pmcp.lock lists it; run pmcp project" >&2; exit 2`
    : "break";
  const listed = `[ -f pmcp.lock ] && grep -qF ${marker} pmcp.lock`;
  const launch = failClosed ? `${run} || exit 2; exit 0` : `exec ${run}`;
  return (
    `${from}cd "$(pwd -P)" && while [ ! -f ${marker} ] && [ "$(pwd)" != / ]; do ` +
    `if ${listed}; then ${removed}; fi; cd ..; done; ` +
    `if [ -f ${marker} ]; then ${launch}; fi; ${skip}` +
    (missing ? `; ${missing}` : "")
  );
}

export const HOOK_PATH = ".agents/pmcp-hooks/hook.mjs";

import { git, gitOk, gitText } from "./exec.js";

// A module cloned bare has no fetch refspec, so no fetch records its origin's branches and
// every commit would look unpushed; fetch them once without touching the config.
function trackOrigin(dir: string): void {
  if (gitOk(dir, ["config", "--get", "remote.origin.fetch"])) return;
  git(dir, ["fetch", "-q", "origin", "+refs/heads/*:refs/remotes/origin/*"]);
}

export function unpushed(dir: string): boolean {
  return (
    gitText(dir, ["rev-list", "--count", "HEAD", "--not", "--remotes"]) !== "0"
  );
}

// A pin fetched by its sha leaves the remote-tracking refs where they were, so a published
// HEAD can look unpushed until the branches are fetched once.
export function pushed(dir: string): boolean {
  trackOrigin(dir);
  if (!unpushed(dir)) return true;
  git(dir, ["fetch", "-q", "origin"]);
  return !unpushed(dir);
}

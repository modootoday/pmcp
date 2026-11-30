import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export interface ClaudeDesk {
  readonly projectRoot: string;
  readonly alias: string;
}

function mainCheckout(worktree: string): string | null {
  try {
    const common = execFileSync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { cwd: worktree, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    if (basename(common) !== ".git") return null;
    return realpathSync(dirname(common));
  } catch {
    return null;
  }
}

// Claude Code keys its conversation history by the directory it starts in, and keeps the
// worktrees it makes under .claude/worktrees of that directory. A desk there is one it can
// enter by name from the project root, so its history stays with the project.
export function claudeDesk(worktree: string): ClaudeDesk | null {
  const projectRoot = mainCheckout(worktree);
  if (!projectRoot || projectRoot === worktree) return null;
  const alias = basename(worktree);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(alias)) return null;
  if (worktree !== join(projectRoot, ".claude", "worktrees", alias))
    return null;
  return { projectRoot, alias };
}

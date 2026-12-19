// Where the system tier lives on a host. Every path is absolute; render and install place them
// under a prefix (the --out directory, or / for a real install).

export const SYSTEM_DIR = "/etc/pmcp";
export const SYSTEM_POLICY = `${SYSTEM_DIR}/policy.json`;
export const SYSTEM_HOOK = `${SYSTEM_DIR}/hook.mjs`;
export const SYSTEM_MANIFEST = `${SYSTEM_DIR}/manifest.json`;
export const SYSTEM_PENDING = `${SYSTEM_DIR}/manifest.next.json`;
export const CLAUDE_MANAGED_DIR = "/etc/claude-code";
export const CLAUDE_MANAGED = `${CLAUDE_MANAGED_DIR}/managed-settings.d/50-pmcp.json`;
export const CODEX_MANAGED_DIR = "/etc/codex";
export const CODEX_REQUIREMENTS = `${CODEX_MANAGED_DIR}/requirements.toml`;

// The directories the tier depends on; each must be root-owned with no group or other write.
export const MANAGED_DIRS: readonly string[] = [
  SYSTEM_DIR,
  CLAUDE_MANAGED_DIR,
  CODEX_MANAGED_DIR,
];

// Every file render may write, in the order it writes them.
export const RENDERED_FILES: readonly string[] = [
  SYSTEM_POLICY,
  SYSTEM_HOOK,
  CLAUDE_MANAGED,
  CODEX_REQUIREMENTS,
];

// An absolute system path under a prefix directory.
export function under(prefix: string, path: string): string {
  return `${prefix.replace(/\/+$/u, "")}${path}`;
}

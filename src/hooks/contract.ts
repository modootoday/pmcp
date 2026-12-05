// The hook bundle takes nothing from outside hooks, logging, sessions and git, so it keeps this
// copy of src/runtime/ids.ts; __tests__/runtime/ids.test.ts pins the two equal.
export type RuntimeId =
  "claude" | "codex" | "gemini" | "antigravity" | "grok" | "opencode";
export const RUNTIME_IDS: readonly RuntimeId[] = [
  "claude",
  "codex",
  "gemini",
  "antigravity",
  "grok",
  "opencode",
];
// Runtimes [hooks] targets defaults to; the others are opt-in by naming them in targets.
export const DEFAULT_RUNTIME_IDS: readonly RuntimeId[] = ["claude", "codex"];

export type NeutralEvent =
  | "session_start"
  | "prompt"
  | "before_tool"
  | "after_tool"
  | "stop"
  | "session_end"
  | "notification";
export const NEUTRAL_EVENTS: readonly NeutralEvent[] = [
  "session_start",
  "prompt",
  "before_tool",
  "after_tool",
  "stop",
  "session_end",
  "notification",
];

export type ToolKind = "shell" | "edit" | "read" | "other";

export interface ShellStep {
  readonly argv: readonly string[];

  readonly raw: readonly string[];

  readonly assigned: readonly string[];

  readonly dir: string;

  readonly redirects: readonly ShellRedirect[];
}

// A redirection of a step: op as written (<, >>, 2>&1 has op >& and fd 2), target after quote removal.
export interface ShellRedirect {
  readonly op: string;
  readonly fd: string;
  readonly target: string;
}

export interface EditRequest {
  readonly path: string;
  readonly content?: string;
  readonly append?: boolean;
  readonly replacements?: readonly {
    readonly old: string;
    readonly new: string;
    readonly all: boolean;
  }[];
}

export interface HookInput {
  readonly contract: 2;
  readonly runtime: RuntimeId;
  readonly event: NeutralEvent;
  readonly session: {
    readonly id: string;
    readonly pid?: number;
    readonly agentType?: string;
    readonly turnId?: string;
    // Where the runtime takes prompts for this session from outside (opencode's server URL).
    readonly wakeUrl?: string;
    // The runtime's permission mode as it reports it, so a wake can tell when it will be held.
    readonly permissionMode?: string;
  };
  readonly cwd: string;
  readonly projectRoot: string;
  readonly tool?: {
    readonly kind: ToolKind;
    readonly native: string;

    readonly command?: string;

    readonly steps?: readonly ShellStep[];
    // Every redirection the command makes, compound commands' included.
    readonly redirects?: readonly ShellRedirect[];
    // Why the command is not shell syntax; set instead of steps.
    readonly syntaxError?: string;
    readonly paths: readonly string[];
    // What an edit asks for, when the runtime's payload says: the whole new text, or
    // replacements in the file as it stands, in order. Absent when it cannot say.
    readonly edit?: EditRequest;
  };
  readonly prompt?: string;
  readonly stop?: { readonly lastMessage?: string; readonly active?: boolean };
  readonly notification?: {
    readonly type?: string;
    readonly message?: string;
  };
}

export type Verdict = "allow" | "deny" | "ask";

export interface Decision {
  readonly verdict?: Verdict;
  readonly reason?: string;
  readonly context?: readonly string[];
  readonly feedback?: string;
}

// observe evaluates and logs the guard but hands the runtime nothing: no verdict, no context.
export type Mode = "deny" | "ask" | "warn" | "observe" | "off" | "graded";

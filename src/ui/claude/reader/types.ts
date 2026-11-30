import type {
  Broadcast,
  Lease,
  Pause,
  SessionRecord as StoredRecord,
} from "../../../sessions/types";

export type { Broadcast, Lease, Pause } from "../../../sessions/types";

export interface SessionRecord extends StoredRecord {
  readonly behind?: number;
}

export interface SessionSnapshot {
  readonly records: readonly SessionRecord[];
  readonly pause: Pause | null;
  readonly lease: Lease | null;
  readonly broadcast: Broadcast | null;
}

export interface UiSettings {
  readonly stateDir?: string;
  readonly sessionsPane: boolean;
  readonly statusBand: boolean;
  readonly commands: boolean;
  readonly holdForeignEdits: boolean;
  // [git.worktrees] root, absolute once parsed; absent in files projected before it was written.
  readonly worktreeRoot?: string;
  // [ui.claude] status_command: an argv whose first output line the band appends.
  readonly statusCommand?: readonly string[];
}

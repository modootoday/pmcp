import type { SessionStore } from "../../../sessions/types.js";

export interface ClaimantsOptions {
  readonly lane?: string;
  readonly laneScoped?: boolean;
}

export function claimants(
  store: SessionStore,
  session: string,
  root: string,
  options?: ClaimantsOptions,
): string[] {
  const ownLane = options?.lane?.trim();
  const scoped = options?.laneScoped === true && !!ownLane;
  return store.registry
    .list()
    .filter((record) => {
      if (
        !record.live ||
        record.session === session ||
        record.worktree !== root
      )
        return false;
      // Only exempt other live sessions explicitly pinned to a different virtual lane.
      if (scoped && record.lane && record.lane !== ownLane) return false;
      return true;
    })
    .map((record) => record.alias || record.session.slice(0, 8));
}

export function claimantNotice(root: string, names: readonly string[]): string {
  return `Another live session works in ${root}: ${names.join(", ")}. Edit only files that are yours, and name every path when you commit.`;
}

export function claimantRefusal(
  root: string,
  names: readonly string[],
): string {
  return `Refused edit in ${root}: another live session owns this worktree (${names.join(", ")}). Switch to your own worktree or coordinate through pmcp sessions.`;
}

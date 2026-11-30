import {
  asBroadcast,
  asLease,
  asPause,
  asRecord,
} from "../../../sessions/format";
import type { Lease, SessionRecord, SessionSnapshot } from "./types";

export const STATUS_SCHEMA = "pmcp.sessions.status.v1";
export const STATUS_ARGS = ["sessions", "status", "--json"] as const;

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

// The lease held longest is the one a person may need to look at.
function oldest(leases: readonly Lease[]): Lease | null {
  let held: Lease | null = null;
  for (const lease of leases)
    if (!held || Date.parse(lease.since) < Date.parse(held.since)) held = lease;
  return held;
}

// The CLI decides who is live and where state is; a second rule here could disagree with it.
export function parseStatus(output: string): SessionSnapshot | null {
  let envelope: unknown;
  try {
    envelope = JSON.parse(output);
  } catch {
    return null;
  }
  if (envelope === null || typeof envelope !== "object") return null;
  const { schema, ok, data } = envelope as Record<string, unknown>;
  if (schema !== STATUS_SCHEMA || ok !== true) return null;
  if (data === null || typeof data !== "object") return null;
  const fields = data as Record<string, unknown>;
  const records = list(fields["live"])
    .map(asRecord)
    .filter((record): record is SessionRecord => record !== null)
    .filter((record) => record["live"] !== false);
  const leases = list(fields["leases"])
    .map(asLease)
    .filter((lease): lease is Lease => lease !== null);
  const broadcasts = list(fields["broadcasts"])
    .map(asBroadcast)
    .filter((entry) => entry !== null);
  return {
    records,
    pause: asPause(fields["pause"]),
    lease: oldest(leases),
    broadcast: broadcasts.at(-1) ?? null,
  };
}

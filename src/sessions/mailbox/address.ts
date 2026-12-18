import type { SessionRecord } from "../types.js";

export const SHORT_ID = /^[0-9a-z][0-9a-z_-]{7,}$/iu;

export class AddressError extends Error {}

function owners(prefix: string, records: readonly SessionRecord[]): string[] {
  return [
    ...new Set(
      records
        .filter((record) => record.session.startsWith(prefix))
        .map((record) => record.session),
    ),
  ];
}

// status prints a session as its first eight characters; send takes that bare id, and a
// session: prefix, only when it names one recorded session. Other selectors pass unchanged.
export function resolveSessionIds(
  selectors: readonly string[],
  records: readonly SessionRecord[],
): string[] {
  return selectors.map((selector) => {
    const bare = !selector.includes(":") && selector !== "all";
    const prefix = bare ? selector : sessionPrefix(selector);
    if (prefix === undefined) return selector;
    if (bare && !SHORT_ID.test(prefix)) return selector;
    const found = owners(prefix, records);
    if (found.length > 1)
      throw new AddressError(
        `--to ${selector} matches ${found.length} sessions (${found.map((id) => id.slice(0, 12)).join(", ")}); give more of the id`,
      );
    if (found.length === 1) return `session:${found[0]}`;
    return selector;
  });
}

function sessionPrefix(selector: string): string | undefined {
  if (!selector.startsWith("session:")) return undefined;
  const value = selector.slice("session:".length);
  return value.length > 0 ? value : undefined;
}

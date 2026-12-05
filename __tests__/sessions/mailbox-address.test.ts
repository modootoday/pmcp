import { describe, expect, it } from "vitest";

import {
  AddressError,
  resolveSessionIds,
} from "../../src/sessions/mailbox/address.js";
import type { SessionRecord } from "../../src/sessions/types.js";

const KIT = "1234abcd-0000-4000-codex-kit";
const BO = "1234abcd-1111-4000-codex-bo";
const LEAD = "9876fedc-2222-4000-claude-lead";
const records: SessionRecord[] = [{ session: KIT }, { session: LEAD }];

describe("send --to with the id status prints", () => {
  it("resolves an 8-character prefix, or a longer one, to the full id", () => {
    expect(resolveSessionIds(["1234abcd"], records)).toEqual([
      `session:${KIT}`,
    ]);
    expect(resolveSessionIds(["9876fedc-22"], records)).toEqual([
      `session:${LEAD}`,
    ]);
  });

  it("refuses a prefix two recorded sessions share", () => {
    const both = [...records, { session: BO }];
    expect(() => resolveSessionIds(["1234abcd"], both)).toThrow(AddressError);
    expect(() => resolveSessionIds(["session:1234abcd"], both)).toThrow(
      "matches 2 sessions",
    );
  });

  it("does not take a word shorter than 8 characters as an id", () => {
    expect(resolveSessionIds(["1234abc"], records)).toEqual(["1234abc"]);
  });

  it("resolves a session: prefix and keeps an unknown one as written", () => {
    expect(resolveSessionIds(["session:9876fedc"], records)).toEqual([
      `session:${LEAD}`,
    ]);
    expect(resolveSessionIds(["session:ffffffff"], records)).toEqual([
      "session:ffffffff",
    ]);
  });

  it("passes other selectors through unchanged", () => {
    const selectors = [
      "alias:x",
      "role:reviewer",
      "worktree:/w/a",
      "desk:a",
      "all",
    ];
    expect(resolveSessionIds(selectors, records)).toEqual(selectors);
  });
});

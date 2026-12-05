import { describe, expect, it } from "vitest";

import { RUNTIMES } from "../../src/hooks/runtimes/index.js";
import { wakeWanted } from "../../src/sessions/mailbox/wake-default.js";
import { readMailbox } from "../../src/sessions/settings.js";
import {
  compiled,
  decide,
  fixture,
  guard,
  scratchStore,
} from "../hooks/helpers.js";

describe("where a wake goes", () => {
  it("records the opencode server URL the plugin reports at session start", async () => {
    const store = scratchStore();
    const payload = {
      ...fixture("opencode", "session.created"),
      serverUrl: "http://127.0.0.1:4096",
    };
    const input = RUNTIMES.opencode.normalize(
      "session.created",
      payload,
      "/w",
    )!;
    await decide(input, compiled([guard("sessions.registry", "warn")]), {
      store,
    });
    expect(store.registry.get(input.session.id)?.["wakeUrl"]).toBe(
      "http://127.0.0.1:4096",
    );
  });

  it("records the permission mode Claude reports, so a held wake can be named", async () => {
    const store = scratchStore();
    const payload = {
      ...fixture("claude", "PreToolUse.Bash"),
      permission_mode: "bypassPermissions",
    };
    const input = RUNTIMES.claude.normalize("PreToolUse", payload, "/w")!;
    await decide(input, compiled([guard("sessions.registry", "warn")]), {
      store,
    });
    expect(store.registry.get(input.session.id)?.["permissionMode"]).toBe(
      "bypassPermissions",
    );
  });

  it("reads [sessions.mailbox] wake, absent unless set", () => {
    expect(readMailbox({ wake: true }).wake).toBe(true);
    expect(readMailbox({ wake: false }).wake).toBe(false);
    expect(readMailbox({})).not.toHaveProperty("wake");
    expect(() => readMailbox({ wake: "yes" })).toThrow(
      "[sessions.mailbox] wake must be true or false",
    );
  });
});

describe("whether a send wakes", () => {
  const settings = readMailbox({});
  const none = { wake: false, noWake: false };

  it("wakes named recipients by default and leaves a message to all alone", () => {
    expect(wakeWanted(["alias:kit"], none, settings)).toBe(true);
    expect(wakeWanted(["session:aaaaaaaa"], none, settings)).toBe(true);
    expect(wakeWanted(["all"], none, settings)).toBe(false);
    expect(wakeWanted(["all"], { ...none, wake: true }, settings)).toBe(true);
  });

  it("opts out with --no-wake or wake = false, and --wake still overrides the key", () => {
    const off = readMailbox({ wake: false });
    expect(wakeWanted(["alias:kit"], { ...none, noWake: true }, settings)).toBe(
      false,
    );
    expect(wakeWanted(["alias:kit"], none, off)).toBe(false);
    expect(wakeWanted(["alias:kit"], { ...none, wake: true }, off)).toBe(true);
    expect(wakeWanted(["all"], none, readMailbox({ wake: true }))).toBe(true);
  });
});

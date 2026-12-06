import { describe, expect, it } from "vitest";

import { compileHooks } from "../../src/hooks/compile.js";

const compile = (sessions: Record<string, unknown>) =>
  compileHooks(
    { hooks: { targets: ["claude"] }, sessions },
    { root: "/w", tools: new Set(["claude"]) },
  );

describe("[sessions.mailbox] compiles into the hook policy", () => {
  it("adds the delivery guard with the role table and the store settings", () => {
    const out = compile({
      mailbox: { ttl_minutes: 90, max_delivered: 2 },
      roles: { reviewer: { agent_type: "code-reviewer" } },
    });
    expect(out.policy?.guards).toContainEqual({
      id: "sessions.mailbox",
      mode: "warn",
      options: { roles: { reviewer: { agent_type: "code-reviewer" } } },
    });
    expect(out.policy?.sessions.mailbox).toEqual({
      enabled: true,
      ttlMinutes: 90,
      maxDelivered: 2,
      audit: true,
    });
  });

  // 0.44.3 compiled an unset wake (and wake = false) to no key; unset must still give no key,
  // so policy.json and its pmcp.lock hash stay byte-identical across the upgrade.
  it("compiles an unset wake to the same policy as before, and wake = false as an opt-out", () => {
    const unset = compile({ mailbox: { ttl_minutes: 90 } });
    expect(unset.policy?.sessions.mailbox).toEqual({
      enabled: true,
      ttlMinutes: 90,
      maxDelivered: 5,
      audit: true,
    });
    expect(
      compile({ mailbox: { wake: false } }).policy?.sessions.mailbox,
    ).toMatchObject({ wake: false });
    expect(
      compile({ mailbox: { wake: true } }).policy?.sessions.mailbox,
    ).toMatchObject({ wake: true });
  });

  it("compiles the follow-up keys only when they are set", () => {
    expect(
      compile({
        mailbox: { rewake_after: 10, escalate_after: 60, escalate_to: "lead" },
      }).policy?.sessions.mailbox,
    ).toMatchObject({ rewakeAfter: 10, escalateAfter: 60, escalateTo: "lead" });
    expect(
      compile({ mailbox: { rewake_after: 0 } }).policy?.sessions.mailbox,
    ).toEqual({
      enabled: true,
      ttlMinutes: 1440,
      maxDelivered: 5,
      audit: true,
      rewakeAfter: 0,
    });
  });

  it("leaves the policy unchanged without the table or with enabled = false", () => {
    for (const sessions of [
      { registry: {} },
      { registry: {}, mailbox: { enabled: false } },
    ]) {
      const out = compile(sessions);
      expect(out.policy?.guards.map((guard) => guard.id)).not.toContain(
        "sessions.mailbox",
      );
      expect(out.policy?.sessions).not.toHaveProperty("mailbox");
    }
  });
});

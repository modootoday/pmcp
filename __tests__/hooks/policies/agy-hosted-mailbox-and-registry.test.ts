import { describe, expect, it } from "vitest";

import { RUNTIMES } from "../../../src/hooks/runtimes/index.js";
import { compiled, decide, fixture, guard, scratchStore } from "../helpers.js";

const root = "/rec/work/probe-agy";
const session = "00000000-0000-4000-8000-000000000001";

describe("pmcp-pty hosted mailbox wake filtering", () => {
  it("delivers mailbox messages to a pmcp-pty hosted antigravity session on prompt when prompt text is absent", async () => {
    const store = scratchStore({
      mailbox: { enabled: true, ttlMinutes: 60, maxDelivered: 5, audit: false },
    });
    store.registry.upsert(session, {
      runtime: "antigravity",
      status: "idle",
      pty: {
        socket: "/tmp/pmcp-test.sock",
        session: "s1",
        instance: "123-456",
      },
    });
    store.mailbox.send({
      from: { alias: "peer" },
      to: [`session:${session}`],
      subject: "ping",
      body: "hello hosted agy",
      once: true,
    });

    const policy = compiled(
      [
        guard("sessions.mailbox", "warn", {
          roles: {},
          events: ["session_start", "prompt"],
        }),
      ],
      { targets: ["antigravity"] },
    );
    const prompt = RUNTIMES.antigravity.normalize(
      "PreInvocation",
      { ...fixture("antigravity", "PreInvocation.first"), initialNumSteps: 4 },
      root,
    )!;
    expect(prompt.prompt).toBeUndefined();
    const out = await decide(prompt, policy, { store });
    expect(out.context?.join("\n")).toContain("hello hosted agy");
  });

  it("keeps holding mail on before_tool for a pmcp-pty hosted Claude session", async () => {
    const store = scratchStore({
      mailbox: { enabled: true, ttlMinutes: 60, maxDelivered: 5, audit: false },
    });
    store.registry.upsert(session, {
      runtime: "claude",
      status: "working",
      pty: {
        socket: "/tmp/pmcp-test.sock",
        session: "s2",
        instance: "123-456",
      },
    });
    store.mailbox.send({
      from: { alias: "peer" },
      to: [`session:${session}`],
      subject: "ping",
      body: "do not hijack claude tool call",
      once: true,
    });

    const policy = compiled(
      [
        guard("sessions.mailbox", "warn", {
          roles: {},
          events: ["session_start", "prompt", "before_tool"],
        }),
      ],
      { targets: ["claude"] },
    );
    const before = {
      contract: 2 as const,
      runtime: "claude" as const,
      event: "before_tool" as const,
      session: { id: session },
      cwd: root,
      projectRoot: root,
      tool: {
        kind: "shell" as const,
        native: "Bash",
        command: "ls",
        paths: [],
      },
    };
    const out = await decide(before, policy, { store });
    expect(out.context).toBeUndefined();
  });

  it("records runtime on first before_tool when session_start was not observed", async () => {
    const store = scratchStore();
    const policy = compiled([guard("sessions.registry", "warn", {})], {
      targets: ["antigravity"],
    });
    const before = {
      contract: 2 as const,
      runtime: "antigravity" as const,
      event: "before_tool" as const,
      session: { id: session },
      cwd: root,
      projectRoot: root,
      tool: {
        kind: "shell" as const,
        native: "run_command",
        command: "git status",
        paths: [],
      },
    };
    await decide(before, policy, { store });
    expect(store.registry.get(session)?.runtime).toBe("antigravity");
  });
});

import { describe, expect, it } from "vitest";

import type { SkillEntry } from "../src/catalog.js";
import {
  createSkillHttpHandler,
  type PmcpTelemetry,
  type TelemetryAttributes,
} from "../src/http.js";

const ENTRIES: SkillEntry[] = [
  {
    name: "mp/kit/one",
    package: "mp/kit",
    slug: "one",
    description: "Does one thing. Use when testing.",
    path: "/nowhere/mp/kit/one/SKILL.md",
    tier: "open",
  },
];

interface Recorded {
  readonly spans: { name: string; attributes: TelemetryAttributes }[];
  readonly points: { name: string; attributes?: TelemetryAttributes }[];
}

function fakeTelemetry(): PmcpTelemetry & Recorded {
  const spans: Recorded["spans"] = [];
  const points: Recorded["points"] = [];
  const instrument = (name: string) => ({
    add: (_v: number, attributes?: TelemetryAttributes) =>
      points.push({ name, ...(attributes ? { attributes } : {}) }),
    record: (_v: number, attributes?: TelemetryAttributes) =>
      points.push({ name, ...(attributes ? { attributes } : {}) }),
  });
  return {
    spans,
    points,
    tracer: {
      startActiveSpan(name, fn) {
        const attributes: Record<string, string | number | boolean> = {};
        spans.push({ name, attributes });
        return fn({
          setAttribute: (k, v) => (attributes[k] = v),
          setStatus: () => undefined,
          end: () => undefined,
        });
      },
    },
    meter: { createCounter: instrument, createHistogram: instrument },
  };
}

const handler = (telemetry: PmcpTelemetry) =>
  createSkillHttpHandler({
    roots: [],
    loadCatalog: () => ENTRIES,
    telemetry,
    authorize: (request) =>
      request.headers.get("authorization") === "Bearer good"
        ? { id: "user-1" }
        : undefined,
  });

const call = (auth: string | undefined, method: string, params: object) =>
  new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      ...(auth ? { authorization: auth } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });

describe("telemetry", () => {
  it("records a refused request by outcome, without the caller", async () => {
    const t = fakeTelemetry();
    const response = await handler(t).fetch(call(undefined, "tools/list", {}));
    expect(response.status).toBe(401);
    expect(t.spans[0]).toEqual({
      name: "pmcp.http.request",
      attributes: {
        "http.response.status_code": 401,
        "pmcp.outcome": "unauthorized",
      },
    });
    expect(t.points).toContainEqual({
      name: "pmcp.http.requests",
      attributes: { outcome: "unauthorized", "http.response.status_code": 401 },
    });
  });

  it("records a tool call under the request span", async () => {
    const t = fakeTelemetry();
    const response = await handler(t).fetch(
      call("Bearer good", "tools/call", {
        name: "skill_call",
        arguments: { name: "mp/kit/missing" },
      }),
    );
    await response.text();
    expect(t.spans.map((s) => s.name)).toEqual([
      "pmcp.http.request",
      "execute_tool skill_call",
    ]);
    expect(t.points).toContainEqual({
      name: "pmcp.tool.calls",
      attributes: { tool: "skill_call", outcome: "tool_error" },
    });
    expect(JSON.stringify(t.points)).not.toContain("user-1");
  });

  it("changes nothing when no telemetry is passed", async () => {
    const response = await createSkillHttpHandler({
      roots: [],
      loadCatalog: () => ENTRIES,
      authorize: () => ({ id: "user-1" }),
    }).fetch(call("Bearer good", "tools/list", {}));
    expect(response.status).toBe(200);
  });
});

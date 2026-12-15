import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { SkillEntry } from "../src/catalog.js";
import { createSkillHttpHandler, visibleTo } from "../src/http.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function writeSkillFixture(
  root: string,
  name: string,
  slug: string,
  tier: string,
): SkillEntry {
  const dir = join(root, slug);
  mkdirSync(join(dir, "references"), { recursive: true });
  const skillPath = join(dir, "SKILL.md");
  writeFileSync(
    skillPath,
    `---\nname: ${slug}\ndescription: Runs ${slug}. Use when verifying ${slug}.\n---\n\n# ${slug}\n\nSecret body for ${slug}.\n`,
  );
  writeFileSync(
    join(dir, "references", "guide.md"),
    `Reference guide for ${slug}.\n`,
  );
  return {
    name,
    package: name.split("/").slice(0, -1).join("/"),
    slug,
    description: `Runs ${slug}. Use when verifying ${slug}.`,
    path: skillPath,
    tier,
  };
}

async function rpc(
  handler: ReturnType<typeof createSkillHttpHandler>,
  token: string,
  name: string,
  args: Record<string, unknown>,
) {
  const response = await handler.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
  );
  const text = await response.text();
  const data = text.startsWith("{")
    ? text
    : (text
        .split("\n")
        .find((line) => line.startsWith("data:"))
        ?.slice(5) ?? "{}");
  return {
    status: response.status,
    body: JSON.parse(data) as Record<string, unknown>,
  };
}

describe("createSkillHttpHandler resolveCatalog", () => {
  it("isolates per-caller private 1:N and team skills across all six MCP tools", async () => {
    const root = mkdtempSync(join(tmpdir(), "pmcp-resolve-catalog-"));
    tempDirs.push(root);

    const openSkill = writeSkillFixture(
      root,
      "mp/open-plugin/open-skill",
      "open-skill",
      "open",
    );
    const freeSkill = writeSkillFixture(
      root,
      "mp/free-plugin/free-skill",
      "free-skill",
      "free",
    );
    const privateA = writeSkillFixture(
      root,
      "vault/acct/private-a",
      "private-a",
      "paid",
    );
    const teamSkill1 = writeSkillFixture(
      root,
      "vault/team/team-skill-1",
      "team-skill-1",
      "paid",
    );

    const grants: Record<string, readonly SkillEntry[]> = {
      "caller-a": [privateA],
      "caller-b": [privateA],
      "caller-c": [],
      "caller-d": [teamSkill1],
    };

    const handler = createSkillHttpHandler({
      roots: [],
      loadCatalog: () => [openSkill, freeSkill],
      authorize: (request) => {
        const auth = request.headers.get("authorization") ?? "";
        const id = auth.replace(/^Bearer\s+/i, "");
        return id in grants ? { id } : undefined;
      },
      resolveCatalog: (_request, caller, base) => [
        ...visibleTo(base, ["open", "free"]),
        ...(grants[caller.id] ?? []),
      ],
    });

    for (const allowedCaller of ["caller-a", "caller-b"] as const) {
      const cat = await rpc(handler, allowedCaller, "skill_catalog", {});
      expect(cat.status).toBe(200);
      expect(JSON.stringify(cat.body)).toContain("private-a");
      expect(JSON.stringify(cat.body)).not.toContain("team-skill-1");

      const found = await rpc(handler, allowedCaller, "skill_find", {
        intent: "private-a",
      });
      expect(JSON.stringify(found.body)).toContain("private-a");

      const described = await rpc(handler, allowedCaller, "skill_describe", {
        name: "vault/acct/private-a",
      });
      expect(JSON.stringify(described.body)).toContain("private-a");

      const read = await rpc(handler, allowedCaller, "skill_read", {
        name: "vault/acct/private-a",
        path: "references/guide.md",
      });
      expect(JSON.stringify(read.body)).toContain(
        "Reference guide for private-a.",
      );

      const called = await rpc(handler, allowedCaller, "skill_call", {
        name: "vault/acct/private-a",
      });
      expect(JSON.stringify(called.body)).toContain(
        "Secret body for private-a.",
      );

      const bundled = await rpc(handler, allowedCaller, "skill_bundle", {
        name: "vault/acct/private-a",
      });
      expect(JSON.stringify(bundled.body)).toContain("references/guide.md");
    }

    for (const deniedCaller of ["caller-c", "caller-d"] as const) {
      for (const [tool, args] of [
        ["skill_catalog", {}],
        ["skill_find", { intent: "private-a" }],
        ["skill_describe", { name: "vault/acct/private-a" }],
        ["skill_read", { name: "vault/acct/private-a" }],
        ["skill_call", { name: "vault/acct/private-a" }],
        ["skill_bundle", { name: "vault/acct/private-a" }],
      ] as const) {
        const res = await rpc(handler, deniedCaller, tool, args);
        expect(res.status).toBe(200);
        const text = JSON.stringify(res.body);
        expect(text).not.toContain("Secret body for private-a.");
        if (tool === "skill_catalog" || tool === "skill_find") {
          expect(text).not.toContain("private-a");
        }
      }
    }

    const teamCat = await rpc(handler, "caller-d", "skill_catalog", {});
    expect(JSON.stringify(teamCat.body)).toContain("team-skill-1");
    expect(JSON.stringify(teamCat.body)).not.toContain("private-a");
  });
});

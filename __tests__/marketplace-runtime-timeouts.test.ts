import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const plugin = join(import.meta.dirname, "..", "plugins", "pmcp-runtime");
const ssot = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      "..",
      "registry",
      "plugins",
      "pmcp-runtime.ssot.json",
    ),
    "utf8",
  ),
) as { timeoutSeconds: number };

function timeouts(relative: string): number[] {
  const hooks = JSON.parse(readFileSync(join(plugin, relative), "utf8")) as {
    hooks: Record<string, { hooks: { timeout: number }[] }[]>;
  };
  return Object.values(hooks.hooks).flatMap((groups) =>
    groups.flatMap((group) => group.hooks.map((hook) => hook.timeout)),
  );
}

describe("pmcp-runtime hook timeouts", () => {
  it("writes the Gemini extension timeout in milliseconds", () => {
    const values = timeouts(".gemini-extension/hooks.json");
    expect(values.length).toBeGreaterThan(0);
    expect(new Set(values)).toEqual(new Set([ssot.timeoutSeconds * 1000]));
  });

  it("keeps the Claude Code timeout in seconds", () => {
    const values = timeouts(".claude-plugin/hooks.json");
    expect(values.length).toBeGreaterThan(0);
    expect(new Set(values)).toEqual(new Set([ssot.timeoutSeconds]));
  });
});

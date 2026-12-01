import { describe, expect, it } from "vitest";

import { RUNTIMES } from "../../src/hooks/runtimes/index.js";
import { compiled, decide, fixture, runShell } from "./helpers.js";

const ROOT = "/tmp/rec/project";
const BUNDLE = [
  ".agents/pmcp-hooks/hook-body.mjs",
  ".agents/pmcp-hooks/hook.mjs",
  ".agents/pmcp-hooks/policy.json",
  "pmcp.lock",
];

async function write(path: string) {
  const payload = fixture("claude", "PreToolUse.Write");
  payload["tool_input"] = { file_path: path, content: "x" };
  const input = RUNTIMES.claude.normalize("PreToolUse", payload, ROOT)!;
  return (await decide(input, compiled([]))).verdict;
}

describe("the hook bundle is not writable by the session it guards", () => {
  it("refuses a Write of any bundle file and of pmcp.lock", async () => {
    for (const file of BUNDLE)
      expect(await write(`${ROOT}/${file}`), file).toBe("deny");
    expect(await write(`${ROOT}/notes.txt`)).toBeUndefined();
  });

  it("refuses a shell call that redirects into, copies over or removes them", async () => {
    for (const file of BUNDLE) {
      for (const command of [
        `echo x > ${file}`,
        `echo x >> ${file}`,
        `rm ${file}`,
        `cp /dev/null ${file}`,
        `mv other ${file}`,
        `sed -i s/a/b/ ${file}`,
        `truncate -s 0 ${file}`,
        `cd .agents && rm -f ../${file}`,
      ]) {
        const out = await runShell("claude", compiled([]), command);
        expect(out.verdict, command).toBe("deny");
      }
    }
  });

  it("leaves reading them, and git commands that name pmcp.lock, alone", async () => {
    for (const command of [
      "cat pmcp.lock",
      "cat .agents/pmcp-hooks/policy.json",
      "git add pmcp.lock",
      "git diff -- pmcp.lock",
      "diff pmcp.lock pmcp.lock.orig",
      "wc -c < .agents/pmcp-hooks/hook-body.mjs",
      "pmcp project",
    ]) {
      const out = await runShell("claude", compiled([]), command);
      expect(out.verdict, command).toBeUndefined();
    }
  });
});

import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, type TestContext } from "vitest";

import { approvedOffFile, readApproved } from "../src/hooks/approved-policy.js";
import { sha256 } from "../src/hooks/compiled.js";
import {
  readRecord,
  removeRecord,
  writeRecord,
} from "../src/project/policy-approval/record.js";
import {
  checkoutStateKey,
  policyApprovalDir,
} from "../src/sessions/state-dir.js";

function checkout(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "pmcp-record-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const dir = policyApprovalDir(root);
  t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return { root, dir };
}

const TEXT = `${JSON.stringify({ contract: 2, emergencyOffFile: "OFF" }, null, 2)}\n`;

describe("the approved policy record", () => {
  it("is kept per checkout, outside the project, in private files", (t) => {
    const { root, dir } = checkout(t);
    expect(dir.startsWith(root)).toBe(false);
    expect(checkoutStateKey(root)).not.toContain("/");
    writeRecord(dir, TEXT, { via: "tty" }, "first", new Date(0));
    expect(statSync(join(dir, "approved.json")).mode & 0o077).toBe(0);
    expect(readRecord(dir)).toEqual({
      sha256: sha256(TEXT),
      operator: { via: "tty" },
      policy: { contract: 2, emergencyOffFile: "OFF" },
      approvedAt: "1970-01-01T00:00:00.000Z",
      how: "first",
    });
    expect(readApproved(root)).toEqual({ sha256: sha256(TEXT) });
    expect(approvedOffFile(root)).toBe("OFF");
  });

  it("reads as absent when there is none and matches nothing when it is damaged", (t) => {
    const { root, dir } = checkout(t);
    expect(readRecord(dir)).toBeNull();
    expect(readApproved(root)).toBeNull();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "approved.json"), "not json");
    expect(readRecord(dir)?.sha256).toBeNull();
    expect(readApproved(root)).toEqual({ sha256: null });
    removeRecord(dir);
    expect(readRecord(dir)).toBeNull();
  });

  it("keeps the operator settings it was written with", (t) => {
    const { dir } = checkout(t);
    const operator = { via: "token" as const, tokenFile: "/secure/token" };
    writeRecord(dir, TEXT, operator, "operator");
    expect(readRecord(dir)?.operator).toEqual(operator);
    expect(readRecord(dir)?.how).toBe("operator");
  });
});

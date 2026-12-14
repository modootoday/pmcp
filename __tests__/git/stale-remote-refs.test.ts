import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { gitlinksBehindPins } from "../../src/git/pins-behind.js";
import { movableSubmodules } from "../../src/git/submodules.js";
import { clone, commit, isolateGit, remote, sh } from "./fixture.js";

beforeAll(isolateGit);

// lib sits on its old pin behind the parent's new one, with both commits present, while its
// origin/main still names an older commit: what a pin fetched by its sha leaves behind.
function staleLib() {
  const origin = remote();
  const lib = remote();
  const seedLib = clone(lib, "seed-lib");
  commit(seedLib, "a.txt", "a\n", "first");
  sh(seedLib, "push", "-q", "origin", "HEAD:main");
  const first = sh(seedLib, "rev-parse", "HEAD");
  commit(seedLib, "b.txt", "b\n", "second");
  sh(seedLib, "push", "-q", "origin", "HEAD:main");
  const seed = clone(origin, "seed-parent");
  sh(seed, "submodule", "add", "-q", lib.bare, "lib");
  sh(seed, "commit", "-q", "-m", "add lib");
  sh(seed, "push", "-q", "origin", "HEAD:main");
  const behind = clone(origin, "behind");
  const dir = join(behind, "lib");
  const oldPin = sh(dir, "rev-parse", "HEAD");
  commit(seedLib, "c.txt", "c\n", "third");
  sh(seedLib, "push", "-q", "origin", "HEAD:main");
  const libDir = join(seed, "lib");
  sh(libDir, "fetch", "-q", "origin");
  sh(libDir, "checkout", "-q", "origin/main");
  sh(seed, "commit", "-q", "-am", "move lib");
  sh(seed, "push", "-q", "origin", "HEAD:main");
  const newPin = sh(libDir, "rev-parse", "HEAD");
  sh(behind, "fetch", "-q", "origin");
  sh(
    behind,
    "-c",
    "submodule.recurse=false",
    "merge",
    "-q",
    "--ff-only",
    "origin/main",
  );
  sh(dir, "fetch", "-q", "origin");
  sh(dir, "update-ref", "refs/remotes/origin/main", first);
  return { behind, dir, oldPin, newPin };
}

describe("a gitlink whose remote-tracking refs are stale", () => {
  it("is movable once its branches are fetched", () => {
    const { behind } = staleLib();
    expect(movableSubmodules(behind)).toEqual(["lib"]);
  });

  it("is reported held with the reason, not refused", () => {
    const { behind, oldPin, newPin } = staleLib();
    expect(gitlinksBehindPins(behind)).toEqual({
      held: [
        `lib: held at ${oldPin.slice(0, 10)}, behind its pin ${newPin.slice(0, 10)}: its commit is on no remote-tracking ref`,
      ],
      refused: [],
    });
  });
});

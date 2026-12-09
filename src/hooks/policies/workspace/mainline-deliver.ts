// Route pushes to the mainline through delivery so replay and gate checks cannot be skipped.

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import type { Decision } from "../../contract.js";
import { ontoTarget } from "../../shell/arks.js";
import { gitCall, gitProgram } from "../../shell/classify.js";
import { detect } from "../../../git/detect.js";
import { checkoutOf } from "../../../sessions/checkout.js";
import { realSteps, shellCall } from "../_shared.js";
import { onlyKeys, pass, type Policy } from "../types.js";

const REASON =
  "This repository's mainline moves only through pmcp git deliver, which replays, gates and pushes one delivery at a time. Commit, then run pmcp git deliver; other branches, other remotes and other repositories push as usual.";
const UNRESOLVED =
  "This push runs in a directory named by a variable the hook cannot resolve (one set by read, a substitution or a loop over computed items), so it is taken as this repository's. Name the directory literally, or loop over literal words (for h in a b; do ...), and pushes to other repositories pass.";

// [git] remote and [git.mainline] branch as declared; detected per push when absent.
export interface MainlineDeliverOptions {
  readonly remote?: string;
  readonly branch?: string;
}

// git push options whose value is the next word.
const VALUE_OPTIONS = new Set([
  "--repo",
  "--receive-pack",
  "--exec",
  "-o",
  "--push-option",
]);
// Options that push every branch, the mainline with them.
const EVERY_BRANCH = new Set(["--all", "--branches", "--mirror"]);

function sameRepository(dir: string, commonDir: string): boolean {
  return checkoutOf(dir)?.commonDir === commonDir;
}

function gitText(dir: string, args: readonly string[]): string {
  const run = spawnSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    timeout: 5000,
  });
  return run.status === 0 ? run.stdout.trim() : "";
}

function names(ref: string, branch: string): boolean {
  if (ref.includes("*")) return true;
  return [branch, `heads/${branch}`, `refs/heads/${branch}`].includes(ref);
}

function mainlineOf(
  dir: string,
  options: MainlineDeliverOptions,
): { remote: string; branch: string } {
  const ctx = detect(dir, {
    ...(options.remote ? { remote: options.remote } : {}),
    ...(options.branch ? { mainline: options.branch } : {}),
  });
  return {
    remote: options.remote ?? ctx?.remote ?? "origin",
    branch: options.branch ?? ctx?.mainline ?? "main",
  };
}

// Whether an arks push or lane push lands on the mainline through --onto; null without --onto.
// A missing or unresolved branch name is taken as the mainline.
export function landsOnMainline(
  dir: string,
  args: readonly string[],
  options: MainlineDeliverOptions,
): boolean | null {
  const onto = ontoTarget(args);
  if (onto === null) return null;
  if (onto === "" || onto.includes("$")) return true;
  const { remote, branch } = mainlineOf(dir, options);
  return names(onto, branch) || onto === `${remote}/${branch}`;
}

// Whether `git push <args>` run in dir would move the mainline on the delivery remote. A dry
// run moves nothing; a push it cannot read is taken as moving it.
export function movesMainline(
  dir: string,
  args: readonly string[],
  options: MainlineDeliverOptions,
): boolean {
  const positional: string[] = [];
  let repo = "";
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index]!;
    if (word === "--") {
      positional.push(...args.slice(index + 1));
      break;
    }
    if (!word.startsWith("-") || word === "-") {
      positional.push(word);
      continue;
    }
    const option = word.split("=")[0]!;
    if (option === "-n" || option === "--dry-run") return false;
    if (/^-[a-zA-Z]+$/u.test(word) && word.includes("n")) return false;
    if (EVERY_BRANCH.has(option)) return true;
    if (VALUE_OPTIONS.has(option) && !word.includes("=")) {
      if (option === "--repo") repo = args[index + 1] ?? "";
      index += 1;
      continue;
    }
    if (option === "--repo") repo = word.slice("--repo=".length);
  }
  const { remote, branch } = mainlineOf(dir, options);
  const target = positional[0] ?? repo;
  // Another remote named in this repository is not the mainline's; a URL or path may be.
  if (target && target !== remote && /^[\w.-]+$/u.test(target)) return false;
  const current = gitText(dir, ["symbolic-ref", "--short", "-q", "HEAD"]);
  const refspecs = positional.slice(1);
  if (refspecs.length === 0) {
    if (!current) return false;
    const upstream = gitText(dir, [
      "rev-parse",
      "--abbrev-ref",
      "--symbolic-full-name",
      "@{upstream}",
    ]);
    return current === branch || upstream === `${remote}/${branch}`;
  }
  return refspecs.some((spec) => {
    const plain = spec.replace(/^\+/u, "");
    const colon = plain.indexOf(":");
    let dst =
      colon < 0 ? plain : plain.slice(colon + 1) || plain.slice(0, colon);
    if (dst === "HEAD" || dst === "@") dst = current;
    return dst !== "" && names(dst, branch);
  });
}

export const mainlineDeliver: Policy<MainlineDeliverOptions> = {
  id: "git.mainline.deliver",
  events: ["before_tool"],
  tools: ["shell"],
  fail: "closed",
  defaultMode: "deny",
  options(raw) {
    onlyKeys(raw, ["remote", "branch"]);
    const text = (key: string) => {
      const value = raw[key];
      if (value === undefined) return {};
      if (typeof value !== "string" || value === "")
        throw new Error(`${key} must be a name`);
      return { [key]: value };
    };
    return { ...text("remote"), ...text("branch") };
  },
  evaluate(input, ctx): Decision {
    const call = shellCall(input);
    const project = checkoutOf(input.projectRoot);
    if (!call || !project) return pass;
    for (const step of realSteps(call.steps)) {
      const family = gitProgram(step.argv[0]);
      if (!family) continue;
      const git = gitCall(step.argv);
      const lane =
        family === "arks" && git.sub === "lane" && git.next === "push";
      if (git.sub !== "push" && !lane) continue;
      const dir = resolve(input.cwd, step.dir, git.dir);
      if (!sameRepository(dir, project.commonDir)) continue;
      const args = step.argv.slice(git.at + (lane ? 2 : 1));
      const onto =
        family === "arks" ? landsOnMainline(dir, args, ctx.options) : null;
      const moves = onto ?? (!lane && movesMainline(dir, args, ctx.options));
      if (moves)
        return {
          verdict: "deny",
          reason: dir.includes("$") ? UNRESOLVED : REASON,
        };
    }
    return pass;
  },
};

import { realpathSync, statSync } from "node:fs";
import { dirname } from "node:path";

import { under } from "./paths.js";

const OTHERS_WRITE = 0o022;

// The node the hook runs with is the hook: a binary, or a directory above it, the agents' user
// could replace would run their code with every call. Returns why it is not safe, or null.
export function nodeProblem(
  root: string,
  node: string,
  owner: number,
): string | null {
  let top: string;
  let real: string;
  try {
    top = realpathSync(root);
    real = realpathSync(under(root, node));
  } catch {
    return `node ${node} does not exist`;
  }
  for (let path = real; ; path = dirname(path)) {
    const info = statSync(path);
    if (info.uid !== owner)
      return `node ${node}: ${path} is owned by uid ${info.uid}`;
    if ((info.mode & OTHERS_WRITE) !== 0)
      return `node ${node}: ${path} is writable by group or others`;
    if (path === top || dirname(path) === path) return null;
  }
}

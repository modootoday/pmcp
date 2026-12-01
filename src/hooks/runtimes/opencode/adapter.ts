import { failureCall } from "../failure-call.js";
import type { RuntimeAdapter } from "../types.js";
import { capabilities } from "./capabilities.js";
import { NATIVE_EVENTS, TOOL_KINDS } from "./events.js";
import { render, verdict } from "./output.js";
import { normalize } from "./payload.js";
import { files } from "./projection.js";
import { synthetic } from "./synthetic.js";

export const opencode: RuntimeAdapter = {
  id: "opencode",
  failureCall: failureCall(
    {
      tool: ["input.tool"],
      command: ["args.command", "input.args.command"],
      cwd: ["directory"],
      paths: ["args.filePath", "input.args.filePath"],
    },
    TOOL_KINDS,
  ),
  synthetic,
  capabilities,
  bindings(event, _tools, timeoutSec) {
    const native = NATIVE_EVENTS[event];
    if (!native || capabilities.events[event] === "unsupported") return [];
    return [{ event, native, timeoutSec }];
  },
  normalize,
  render,
  readVerdict: verdict,
  // opencode has no hook configuration to edit; the projection is the generated plugin file.
  project: () => [],
  files,
  nativeFiles: [],
  nativeEvent: (event) => NATIVE_EVENTS[event],
  trust: "none",
};

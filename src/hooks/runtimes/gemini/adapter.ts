import { failureCall } from "../failure-call.js";
import type { RuntimeAdapter } from "../types.js";
import { capabilities } from "./capabilities.js";
import { NATIVE_EVENTS, matcherFor, TOOL_KINDS } from "./events.js";
import { render, verdict } from "./output.js";
import { normalize } from "./payload.js";
import { project, SETTINGS_FILE } from "./projection.js";
import { synthetic } from "./synthetic.js";

const TOOL_EVENTS = new Set(["before_tool", "after_tool"]);

export const gemini: RuntimeAdapter = {
  id: "gemini",
  failureCall: failureCall(
    {
      tool: ["tool_name"],
      command: ["tool_input.command"],
      cwd: ["cwd"],
      paths: [
        "tool_input.file_path",
        "tool_input.absolute_path",
        "tool_input.path",
      ],
    },
    TOOL_KINDS,
  ),
  synthetic,
  capabilities,
  bindings(event, tools, timeoutSec) {
    if (capabilities.events[event] === "unsupported") return [];
    const matcher = TOOL_EVENTS.has(event) ? matcherFor(tools) : undefined;
    return [
      {
        event,
        native: NATIVE_EVENTS[event],
        ...(matcher ? { matcher } : {}),
        timeoutSec,
      },
    ];
  },
  normalize,
  render,
  readVerdict: verdict,
  project,
  nativeFiles: [{ file: SETTINGS_FILE, root: "hooks" }],
  nativeEvent: (event) => NATIVE_EVENTS[event],
  trust: "folder",
};

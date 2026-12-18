import { isAbsolute, resolve } from "node:path";

import type { EditRequest, HookInput, NeutralEvent } from "../../contract.js";
import { toolKind } from "./events.js";

type Raw = Record<string, unknown>;

function object(value: unknown): Raw {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Raw)
    : {};
}

const text = (value: unknown) =>
  typeof value === "string" ? value : undefined;
const count = (value: unknown) => (typeof value === "number" ? value : 0);

// The first model call of a turn is invocationNum 0; a conversation's first turn starts with a
// single step. Later calls in a turn carry nothing a policy reads, so they are not dispatched.
function invocationEvent(raw: Raw): NeutralEvent | null {
  if (count(raw["invocationNum"]) !== 0) return null;
  return count(raw["initialNumSteps"]) <= 1 ? "session_start" : "prompt";
}

const NEUTRAL: Readonly<Record<string, NeutralEvent>> = {
  PreToolUse: "before_tool",
  PostToolUse: "after_tool",
  Stop: "stop",
};

// agy 1.3.3 sends camelCase fields with no session_id, cwd or event name.
export function normalize(
  nativeEvent: string,
  payload: unknown,
  projectRoot: string,
): HookInput | null {
  const raw = object(payload);
  const event =
    nativeEvent === "PreInvocation"
      ? invocationEvent(raw)
      : (NEUTRAL[nativeEvent] ?? null);
  if (!event) return null;
  const call = object(raw["toolCall"]);
  const args = object(call["args"]);
  const workspaces = Array.isArray(raw["workspacePaths"])
    ? raw["workspacePaths"]
    : [];
  const cwd = text(args["Cwd"]) ?? text(workspaces[0]) ?? projectRoot;
  const name = text(call["name"]);
  const kind = name ? toolKind(name) : undefined;
  const target = text(args["TargetFile"]) ?? text(args["Path"]);
  const paths = target
    ? [isAbsolute(target) ? target : resolve(cwd, target)]
    : [];
  return {
    contract: 2,
    runtime: "antigravity",
    event,
    session: { id: text(raw["conversationId"]) ?? "" },
    cwd,
    projectRoot,
    ...(name && kind
      ? {
          tool: {
            kind,
            native: name,
            ...(kind === "shell"
              ? { command: text(args["CommandLine"]) ?? "" }
              : {}),
            paths: kind === "shell" ? [] : paths,
            ...editFields(name, args, paths),
          },
        }
      : {}),
    ...(event === "stop"
      ? { stop: { active: count(raw["executionNum"]) > 0 } }
      : {}),
  };
}

type Replacement = NonNullable<EditRequest["replacements"]>[number];

function chunkReplacement(value: unknown): Replacement | null {
  const item = object(value);
  const old = text(item["TargetContent"]);
  const next = text(item["ReplacementContent"]);
  if (old === undefined || next === undefined) return null;
  return { old, new: next, all: item["AllowMultiple"] === true };
}

// Extract structured edit payloads so pre-edit policies can inspect content before writes.
function editFields(
  name: string,
  args: Raw,
  paths: readonly string[],
): { edit?: EditRequest } {
  const path = paths[0];
  if (path === undefined) return {};
  if (name === "write_to_file") {
    const content = text(args["CodeContent"]);
    return content === undefined ? {} : { edit: { path, content } };
  }
  if (name === "write_file") {
    const content = text(args["Content"]);
    if (content === undefined) return {};
    return args["Append"] === true
      ? { edit: { path, content, append: true } }
      : { edit: { path, content } };
  }
  if (name === "edit_file") {
    // agy edit_file sends either multi-chunk Edits or top-level Target/Replacement.
    if (Array.isArray(args["Edits"])) {
      const items = (args["Edits"] as unknown[]).map((rawItem) => {
        const item = object(rawItem);
        const old = text(item["Target"]);
        const next = text(item["Replacement"]);
        if (old === undefined || next === undefined) return null;
        return { old, new: next, all: item["AllowMultiple"] ?? true };
      });
      if (items.length === 0 || items.some((entry) => !entry)) return {};
      return {
        edit: {
          path,
          replacements: items.map((entry) => ({
            old: entry!.old,
            new: entry!.new,
            all: entry!.all === true,
          })),
        },
      };
    }
    // agy 1.5.18 edit_file replaces every occurrence of Target when it appears multiple times.
    const old = text(args["Target"]);
    const next = text(args["Replacement"]);
    if (old === undefined || next === undefined) return {};
    return { edit: { path, replacements: [{ old, new: next, all: true }] } };
  }
  if (name === "replace_file_content") {
    const item = chunkReplacement(args);
    return item ? { edit: { path, replacements: [item] } } : {};
  }
  if (
    name === "multi_replace_file_content" &&
    Array.isArray(args["ReplacementChunks"])
  ) {
    const list = (args["ReplacementChunks"] as unknown[]).map(chunkReplacement);
    if (list.length === 0 || list.some((item) => !item)) return {};
    return { edit: { path, replacements: list as Replacement[] } };
  }
  return {};
}

import { join } from "node:path";
import { project } from "../apply.js";
import type { ProjectSpec, Tool } from "../spec.js";
import { opencodeDoctor } from "../adapters/opencode-doctor.js";
import { marketplaceDoctor } from "../marketplaces.js";
import { permissionDoctor } from "../permissions.js";
import { uiClaudeDoctor } from "../ui-claude.js";
import type { Finding } from "./types.js";
import type { DoctorOptions } from "./types.js";
import { listed } from "./_shared.js";
import { claude } from "./claude.js";
import { codex } from "./codex.js";
import { gemini } from "./gemini.js";
import { grok } from "./grok.js";
import { antigravity } from "./antigravity.js";
import { sessionsDoctor } from "./sessions.js";
import {
  hostDoctor,
  hostEnvDoctor,
  ptyBinaryDoctor,
  runtimePluginsDoctor,
} from "../host.js";
import { hostApprovalDoctor } from "../host-approval.js";
import { pluginBinaryDoctor } from "../mcp-spec/plugin-binary.js";
import { describeHookProblem, unmanagedHooks } from "../unmanaged-hooks.js";
import { ProjectError } from "../package-rules.js";
import { readLockFile } from "../apply/lock.js";
const LACKS_PROMPT_START = new Set<string>(["antigravity", "grok", "opencode"]);

// Names the events the mailbox listens on and warns when runtimes lack start/prompt hooks.
function mailboxEventsDoctor(
  spec: ProjectSpec,
  options: Pick<DoctorOptions, "only">,
): Finding | null {
  const mailbox = spec.hookBundle?.policy?.sessions.mailbox;
  if (!mailbox?.enabled) return null;
  const events = mailbox.events ?? [
    "session_start",
    "prompt",
    "before_tool",
    "after_tool",
  ];
  const targets = [...spec.tools].filter(
    (tool) => options.only === undefined || options.only.has(tool as Tool),
  );
  const lacking = targets.filter((tool) => LACKS_PROMPT_START.has(tool));
  const eventsStr = events.join(", ");
  if (lacking.length > 0) {
    return {
      tool: "project",
      check: "mailbox events",
      status: "warn",
      detail: `listens on ${eventsStr}; ${lacking.join(", ")} lacks prompt and session_start hooks (pmcp sessions inbox fallback)`,
    };
  }
  return {
    tool: "project",
    check: "mailbox events",
    status: "ok",
    detail: `listens on ${eventsStr}`,
  };
}

export function doctor(spec: ProjectSpec, options: DoctorOptions): Finding[] {
  // Every other check reads pmcp.lock, so one a merge left unreadable is the whole report.
  try {
    readLockFile(spec.root);
  } catch (error) {
    if (!(error instanceof ProjectError)) throw error;
    return [
      {
        tool: "project",
        check: "outputs match sources",
        status: "fail",
        detail: error.message,
      },
    ];
  }
  const check = project(spec, { check: true });
  const findings: Finding[] = [
    check.code === 0
      ? { tool: "project", check: "outputs match sources", status: "ok" }
      : {
          tool: "project",
          check: "outputs match sources",
          status: "fail",
          detail: check.problems.slice(0, 5).join("; "),
        },
  ];
  // Only when there is such an entry, so a project without one keeps its doctor output.
  const unmanaged = unmanagedHooks(spec.root, options.env ?? process.env);
  if (unmanaged.checked > 0)
    findings.push(
      unmanaged.problems.length === 0
        ? {
            tool: "project",
            check: "native hooks pmcp does not own",
            status: "ok",
          }
        : {
            tool: "project",
            check: "native hooks pmcp does not own",
            status: "fail",
            detail: unmanaged.problems.map(describeHookProblem).join("; "),
          },
    );
  findings.push(...sessionsDoctor(spec, options));
  const mailboxRow = mailboxEventsDoctor(spec, options);
  if (mailboxRow) findings.push(mailboxRow);
  findings.push(...hostDoctor(spec));
  if (spec.host) findings.push(hostApprovalDoctor(spec.root));
  if (spec.host) findings.push(ptyBinaryDoctor(process.env));
  if (spec.host) {
    const rtFinding = runtimePluginsDoctor(options.home, spec.tools);
    if (rtFinding) findings.push(rtFinding);
  }
  findings.push(...hostEnvDoctor(spec, process.env));
  findings.push(...pluginBinaryDoctor(spec.mcp));
  const wanted = (tool: Tool) =>
    spec.tools.has(tool) &&
    (options.only === undefined || options.only.has(tool));
  if (wanted("claude")) findings.push(...claude(spec, options));
  if (wanted("claude")) findings.push(...permissionDoctor(spec));
  if (wanted("claude")) findings.push(...uiClaudeDoctor(spec));
  if (wanted("codex")) findings.push(...codex(spec, options));
  if (wanted("codex")) findings.push(...marketplaceDoctor(spec, options.run));
  if (wanted("gemini")) findings.push(...gemini(spec, options));
  if (wanted("grok")) findings.push(...grok(spec, options));
  if (wanted("opencode"))
    findings.push(...opencodeDoctor(spec, options, listed));
  if (wanted("antigravity")) {
    findings.push(...antigravity(spec, options));
  }
  return findings;
}

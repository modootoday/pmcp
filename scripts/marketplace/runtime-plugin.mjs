import { readFileSync } from "node:fs";
import { join } from "node:path";
import { format } from "prettier";

const MARKETPLACE_SSOT = "registry/marketplace.ssot.json";

export function readMarketplaceSsot(root) {
  return JSON.parse(readFileSync(join(root, MARKETPLACE_SSOT), "utf8"));
}

export function readRuntimePluginSsots(root) {
  const mp = readMarketplaceSsot(root);
  return (mp.runtimePlugins ?? []).map((id) => {
    const ssotPath = `registry/plugins/${id}.ssot.json`;
    const ssot = JSON.parse(readFileSync(join(root, ssotPath), "utf8"));
    if (ssot.id !== id) {
      throw new Error(`SSOT plugin id mismatch in ${ssotPath}: expected ${id}`);
    }
    return { marketplace: mp, ssot, ssotPath };
  });
}

async function formatJson(value) {
  return Buffer.from(
    await format(JSON.stringify(value), { parser: "json", printWidth: 80 }),
  );
}

function commandFor(ssot, harness) {
  return ssot.commandTemplate.replaceAll("{{harness}}", harness);
}

// Telemetry never decides a tool call: a missing or older pmcp-pty answers like a quiet one.
function orQuiet(command, reply = "{}") {
  return `${command} || echo '${reply}'`;
}

function buildGroupedHooks(entries, command, timeout) {
  const hooks = {};
  for (const item of entries) {
    const group = {
      ...(item.matcher !== undefined ? { matcher: item.matcher } : {}),
      hooks: [{ type: "command", command: orQuiet(command), timeout }],
    };
    hooks[item.event] = [group];
  }
  return { hooks };
}

function agyReply(event) {
  if (event === "PreToolUse") return '{"decision":"allow"}';
  return "{}";
}

function buildAntigravityHooks(spec, command, timeout) {
  const set = {};
  for (const ev of spec.flatEvents ?? []) {
    set[ev] = [
      {
        type: "command",
        command: orQuiet(`${command} --event ${ev}`, agyReply(ev)),
        timeout,
      },
    ];
  }
  for (const item of spec.groupedEvents ?? []) {
    set[item.event] = [
      {
        matcher: item.matcher,
        hooks: [
          {
            type: "command",
            command: orQuiet(
              `${command} --event ${item.event}`,
              agyReply(item.event),
            ),
            timeout,
          },
        ],
      },
    ];
  }
  return { [spec.hookSetName ?? "pmcp-runtime"]: set };
}

function renderSkillMarkdown(ssot) {
  return `---
name: ${ssot.skill.name}
description: ${ssot.skill.description}
---

# PMCP Runtime Telemetry

This plugin connects hosted agent CLIs (Claude Code, Codex CLI, Gemini CLI, Antigravity, Grok CLI, and OpenCode) to \`pmcp-pty\` and \`pmcp-tui\` through deterministic lifecycle and tool hooks instead of terminal text scraping.

## Commands

- Install telemetry hooks into detected global harness directories:
  \`\`\`bash
  pmcp host install-plugins --dry-run
  pmcp host install-plugins
  \`\`\`
- Verify installed runtime telemetry plugins alongside host configuration:
  \`\`\`bash
  pmcp doctor
  \`\`\`

## How It Works

Each harness emits normalized lifecycle events (\`session_start\`, \`turn_start\`, \`tool_start\`, \`tool_end\`, \`waiting\`, \`permission\`, \`turn_end\`, \`subagent_start\`, \`subagent_stop\`, \`session_end\`) via \`pmcp-pty emit --harness <id>\` over the hosted \`PMCP_PTY_SOCKET\`. Outside a \`pmcp-pty\` session, \`pmcp-pty emit\` exits immediately as a zero-overhead no-op returning \`{}\`.
`;
}

function renderNodeBridgeScript() {
  return `#!/usr/bin/env node
// Fallback UDS telemetry bridge when pmcp-pty is not on PATH; always prints {} and exits 0.
import { createConnection } from "node:net";

const socket = process.env.PMCP_PTY_SOCKET;
const sessionId = process.env.PMCP_PTY_SESSION;
const instance = process.env.PMCP_PTY_INSTANCE;

const args = process.argv.slice(2);
const hIdx = args.indexOf("--harness");
const explicitHarness = hIdx >= 0 ? args[hIdx + 1] : undefined;
const eIdx = args.indexOf("--event");
const explicitEvent = eIdx >= 0 ? args[eIdx + 1] : undefined;

function done(payload) {
  const h = (explicitHarness || "").toLowerCase();
  const isAgy =
    h === "agy" ||
    h === "antigravity" ||
    Boolean(payload && (payload.hookEventName || payload.conversationId));
  const ev =
    explicitEvent ||
    (payload && (payload.hookEventName || payload.hook_event_name));
  if (isAgy && ev === "PreToolUse") {
    process.stdout.write('{"decision":"allow"}\\n');
  } else {
    process.stdout.write("{}\\n");
  }
}

if (!socket || !sessionId || !instance) {
  done(null);
  process.exit(0);
}

const chunks = [];
let total = 0;
process.stdin.on("data", (c) => {
  if (total < 1024 * 1024) {
    chunks.push(c);
    total += c.length;
  }
});

process.stdin.on("end", () => {
  let payload = {};
  try {
    const raw = Buffer.concat(chunks).toString("utf8").trim();
    if (raw) payload = JSON.parse(raw);
  } catch {
    payload = {};
  }

  const rawEvent =
    payload.hook_event_name || payload.hookEventName || payload.event || "";
  const harness = (explicitHarness || "claude").toLowerCase();
  if (
    harness === "claude" &&
    (process.env.GROK_WORKSPACE_ROOT || payload.workspaceRoot)
  ) {
    done(payload);
    return;
  }

  const map = {
    SessionStart: "session_start",
    UserPromptSubmit: "turn_start",
    BeforeAgent: "turn_start",
    PreInvocation: "turn_start",
    PreToolUse: "tool_start",
    BeforeTool: "tool_start",
    PostToolUse: "tool_end",
    PostToolUseFailure: "tool_end",
    AfterTool: "tool_end",
    PermissionDenied: "tool_end",
    PermissionRequest: "permission",
    SubagentStart: "subagent_start",
    SubagentStop: "subagent_stop",
    Stop: "turn_end",
    StopCancelled: "turn_end",
    StopFailure: "turn_end",
    Interrupt: "turn_end",
    AfterAgent: "turn_end",
    SessionEnd: "session_end",
  };
  let kind = map[rawEvent] || null;
  let message =
    payload.last_assistant_message ||
    payload.lastMessage ||
    payload.prompt_response ||
    undefined;
  if (rawEvent === "Notification") {
    const ntype = String(payload.notification_type || payload.type || "");
    const lower = ntype.toLowerCase();
    const note = \`\${ntype} \${payload.message || ""}\`.toLowerCase();
    if (
      lower !== "idle_prompt" &&
      lower !== "auth_success" &&
      /permission|elicitation|approval|confirm|waiting_for_input/.test(note)
    ) {
      kind = "waiting";
      message = ntype || String(payload.message || "waiting");
    }
  }
  if (!kind) {
    done(payload);
    return;
  }

  const fullyIdle =
    payload.continuationActive === true || payload.fullyIdle === false
      ? false
      : undefined;
  const req = {
    op: "event",
    id: sessionId,
    kind,
    harness: harness === "antigravity" ? "agy" : harness,
    session:
      payload.session_id ||
      payload.sessionId ||
      payload.conversationId ||
      payload.thread_id ||
      undefined,
    tool:
      payload.tool_name ||
      payload.toolName ||
      (typeof payload.tool === "string" ? payload.tool : payload.tool?.name) ||
      undefined,
    tool_call_id:
      payload.tool_use_id ||
      payload.tool_call_id ||
      payload.toolCallId ||
      undefined,
    message: typeof message === "string" ? message.slice(0, 4096) : undefined,
    ...(fullyIdle === false ? { fully_idle: false } : {}),
    expect: { instance },
  };

  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    done(payload);
  };
  const client = createConnection(socket);
  client.setTimeout(250, () => {
    client.destroy();
    finish();
  });
  client.on("error", () => {
    client.destroy();
    finish();
  });
  client.on("connect", () => {
    client.end(\`\${JSON.stringify(req)}\\n\`, finish);
  });
});
`;
}

function renderOpenCodePlugin() {
  return `// Zero-spawn in-process OpenCode telemetry plugin for pmcp-pty and pmcp-tui.
import { createConnection } from "node:net";

function send(kind, extra = {}) {
  const socket = process.env.PMCP_PTY_SOCKET;
  const id = process.env.PMCP_PTY_SESSION;
  const instance = process.env.PMCP_PTY_INSTANCE;
  if (!socket || !id || !instance) return;
  const line = JSON.stringify({
    op: "event",
    id,
    kind,
    harness: "opencode",
    ...extra,
    expect: { instance },
  });
  try {
    const client = createConnection(socket);
    client.setTimeout(200, () => client.destroy());
    client.on("error", () => client.destroy());
    client.on("connect", () => client.end(\`\${line}\\n\`));
  } catch {
    // Fail-open so OpenCode never blocks on telemetry.
  }
}

export const PmcpRuntimePlugin = async () => ({
  event: async ({ event }) => {
    const type = event?.type;
    const props = event?.properties ?? {};
    const session = props.sessionID || props.sessionId || props.id;
    if (type === "session.created") {
      send("session_start", { session });
    } else if (type === "session.idle") {
      send("turn_end", { session });
    } else if (type === "session.status") {
      const st = props.status?.type ?? props.status;
      if (st === "busy") send("turn_start", { session });
      else if (st === "idle") send("turn_end", { session });
      else if (st === "retry") send("waiting", { session, message: "retry" });
    } else if (type === "permission.asked") {
      send("permission", {
        session,
        message: props.permission || props.title || "permission",
      });
    }
  },
  "chat.message": async (input) => {
    send("turn_start", { session: input?.sessionID });
  },
  "tool.execute.before": async (input) => {
    send("tool_start", {
      session: input?.sessionID,
      tool: input?.tool,
      tool_call_id: input?.callID,
    });
  },
  "tool.execute.after": async (input) => {
    send("tool_end", {
      session: input?.sessionID,
      tool: input?.tool,
      tool_call_id: input?.callID,
    });
  },
});

export default PmcpRuntimePlugin;
`;
}

export async function runtimePluginFiles(root, descriptor) {
  const mp = readMarketplaceSsot(root);
  const ssot = descriptor.ssot;
  const prefix = `plugins/${descriptor.id}`;
  const files = new Map();
  const timeout = ssot.timeoutSeconds ?? 5;

  const identity = {
    name: descriptor.id,
    version: descriptor.version,
    description: ssot.description,
    author: mp.owner,
    license: mp.license,
    repository: mp.repository,
    homepage: mp.homepage,
    keywords: ssot.keywords,
  };

  // 1. Antigravity root manifest + root hooks.json (flat + grouped contract).
  files.set(
    `${prefix}/plugin.json`,
    await formatJson({
      $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
      ...identity,
    }),
  );
  files.set(
    `${prefix}/${ssot.harnesses.agy.hooksPath}`,
    await formatJson(
      buildAntigravityHooks(
        ssot.harnesses.agy,
        commandFor(ssot, "agy"),
        timeout,
      ),
    ),
  );

  // 2. Claude Code native plugin.
  files.set(
    `${prefix}/${ssot.harnesses.claude.manifestPath}`,
    await formatJson({
      ...identity,
      skills: "./skills/",
      hooks: `./${ssot.harnesses.claude.hooksPath}`,
    }),
  );
  files.set(
    `${prefix}/${ssot.harnesses.claude.hooksPath}`,
    await formatJson(
      buildGroupedHooks(
        ssot.harnesses.claude.events,
        commandFor(ssot, "claude"),
        timeout,
      ),
    ),
  );

  // 3. Codex CLI native plugin.
  files.set(
    `${prefix}/${ssot.harnesses.codex.manifestPath}`,
    await formatJson({
      ...identity,
      skills: "./skills/",
      hooks: `./${ssot.harnesses.codex.hooksPath}`,
      interface: {
        displayName: ssot.displayName,
        shortDescription: ssot.shortDescription,
        longDescription: ssot.description,
        developerName: mp.owner.name,
        category: ssot.category,
        capabilities: ["Read"],
        websiteURL: mp.homepage,
      },
    }),
  );
  files.set(
    `${prefix}/${ssot.harnesses.codex.hooksPath}`,
    await formatJson(
      buildGroupedHooks(
        ssot.harnesses.codex.events,
        commandFor(ssot, "codex"),
        timeout,
      ),
    ),
  );

  // 4. Gemini CLI extension.
  files.set(
    `${prefix}/${ssot.harnesses.gemini.manifestPath}`,
    await formatJson({
      name: descriptor.id,
      version: descriptor.version,
      description: ssot.description,
    }),
  );
  files.set(
    `${prefix}/${ssot.harnesses.gemini.hooksPath}`,
    await formatJson(
      buildGroupedHooks(
        ssot.harnesses.gemini.events,
        commandFor(ssot, "gemini"),
        // Gemini reads hook timeouts in milliseconds; the others read seconds.
        timeout * 1000,
      ),
    ),
  );

  // 5. Grok CLI native plugin.
  files.set(
    `${prefix}/${ssot.harnesses.grok.manifestPath}`,
    await formatJson({
      ...identity,
      skills: "./skills/",
      hooks: `./${ssot.harnesses.grok.hooksPath}`,
    }),
  );
  files.set(
    `${prefix}/${ssot.harnesses.grok.hooksPath}`,
    await formatJson(
      buildGroupedHooks(
        ssot.harnesses.grok.events,
        commandFor(ssot, "grok"),
        timeout,
      ),
    ),
  );

  // 6. OpenCode in-process JS plugin.
  files.set(
    `${prefix}/${ssot.harnesses.opencode.pluginPath}`,
    Buffer.from(renderOpenCodePlugin()),
  );

  // Shared skill + Node fallback bridge.
  files.set(
    `${prefix}/skills/${ssot.skill.name}/SKILL.md`,
    Buffer.from(renderSkillMarkdown(ssot)),
  );
  files.set(
    `${prefix}/scripts/pmcp-hook-bridge.mjs`,
    Buffer.from(renderNodeBridgeScript()),
  );

  return files;
}

export function grokPluginIndex(root, descriptors) {
  const mp = readMarketplaceSsot(root);
  const featured = descriptors.filter((d) => d.bridge || d.runtimePlugin);
  return {
    marketplace: mp.name,
    owner: mp.owner.name,
    repository: mp.repository,
    plugins: featured.map((d) => ({
      name: d.id,
      version: d.version,
      description: d.description,
      path: `plugins/${d.id}`,
      harnesses: d.runtimePlugin
        ? Object.keys(d.ssot.harnesses)
        : ["claude", "codex", "gemini", "grok", "agy"],
    })),
  };
}

// Compose MCP operations from transport-independent tools so hosts can reuse the same catalog behavior.

import { McpServer } from "@modelcontextprotocol/server";

import { registerSkillPrompts } from "./prompts.js";
import { registerSkillResources } from "./resources.js";
import {
  createSkillTools,
  type SkillServerOptions,
  type SkillTools,
} from "./server.js";
import {
  registerSkillsExtension,
  type SkillsExtensionOptions,
} from "./skills-extension.js";
import { registerBundleTool } from "./tools/bundle.js";
import { registerCallTool } from "./tools/call.js";
import { registerCatalogTool } from "./tools/catalog.js";
import { registerDescribeTool } from "./tools/describe.js";
import { registerFindTool } from "./tools/find.js";
import { registerReadTool } from "./tools/read.js";
import { registerMailboxTools } from "./tools/mailbox.js";
import type { MailboxService } from "./mailbox/service.js";
import { createRecorder, type Recorder } from "./telemetry.js";

export const SERVER_NAME = "pmcp";

export const SERVER_VERSION = "0.47.0";

export const MAX_TOOL_INPUT_ELEMENTS = 10_000;

// Export registration separately so existing MCP hosts need not start another server process.
export function registerSkillTools(
  server: McpServer,
  tools: SkillTools,
): McpServer {
  registerCatalogTool(server, tools);
  registerFindTool(server, tools);
  registerDescribeTool(server, tools);
  registerReadTool(server, tools);
  registerCallTool(server, tools);
  registerBundleTool(server, tools);
  return server;
}

export interface SkillMcpOptions extends SkillServerOptions {
  readonly mailbox?: MailboxService;

  readonly prompts?: boolean;
  readonly skillsExtension?: SkillsExtensionOptions;
}

// Wrap registration rather than each tool, so a tool added later is measured without touching it.
function instrument(server: McpServer, recorder: Recorder): void {
  const register = server.registerTool.bind(server);
  server.registerTool = ((name: string, config: unknown, handler: unknown) =>
    register(
      name,
      config as never,
      ((...args: unknown[]) =>
        recorder.tool(name, async () =>
          (handler as (...a: unknown[]) => unknown)(...args),
        )) as never,
    )) as typeof server.registerTool;
}

// Load the catalog lazily so connecting without requests does not pay for discovery.
export function createSkillServer(options: SkillMcpOptions): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS },
  );
  if (options.telemetry) instrument(server, createRecorder(options.telemetry));
  const tools = createSkillTools(options);
  registerSkillsExtension(server, tools.skillsReady, options.skillsExtension);
  registerSkillResources(server, tools.skillsReady);
  if (options.prompts) registerSkillPrompts(server, tools);
  if (options.mailbox) registerMailboxTools(server, options.mailbox);
  return registerSkillTools(server, tools);
}

import { resolve } from "node:path";

import {
  ArgumentError,
  EXIT,
  NO_CONFIG,
  one,
  type Command,
  type CommandContext,
} from "../cli/command.js";
import { invocation } from "../cli/invocation.js";
import {
  applyInstall,
  planInstall,
  readSystemSettings,
  renderDigest,
  renderSystem,
  sha256,
  SystemInstallError,
  SystemRenderError,
  writeRendered,
  type InstallOptions,
  type SystemSettings,
} from "../system/index.js";
import { configFrom } from "./config-from.js";
import { systemSpec } from "./specs/system.js";

const ROOT_OWNER = { uid: 0, gid: 0 };

function settingsFrom(context: CommandContext): SystemSettings {
  const config = configFrom(context);
  if (config === null) throw new ArgumentError(NO_CONFIG);
  try {
    return readSystemSettings(config.raw["system"]);
  } catch (error) {
    throw new ArgumentError(`${config.path}: ${(error as Error).message}`);
  }
}

function render(context: CommandContext): number {
  const out = one(context.args, "out");
  if (out === undefined)
    throw new ArgumentError("name the directory: --out <dir>");
  const settings = settingsFrom(context);
  let files;
  try {
    files = renderSystem(settings);
  } catch (error) {
    if (error instanceof SystemRenderError) throw error;
    throw new ArgumentError(`[system.guards] ${(error as Error).message}`);
  }
  const dir = resolve(context.cwd, out);
  const written = writeRendered(dir, files);
  const shas: Record<string, string> = {};
  for (const [index, file] of files.entries()) {
    shas[file.path] = sha256(file.content);
    context.ui.info("wrote", `${written[index]} sha256 ${shas[file.path]}`);
  }
  const digest = renderDigest(shas);
  context.ui.success(
    `Rendered the system tier, digest ${digest}`,
    `review it, then: sudo ${invocation(context.env)} system install ${out} --expect ${digest}`,
  );
  return EXIT.ok;
}

function install(context: CommandContext): number {
  const source = context.args.positional[1];
  if (source === undefined)
    throw new ArgumentError(
      "name the rendered directory: pmcp system install <dir>",
    );
  const dryRun = context.args.flags.has("dry-run");
  const expect = one(context.args, "expect");
  const options: InstallOptions = {
    source: resolve(context.cwd, source),
    root: resolve(context.cwd, one(context.args, "root") ?? "/"),
    uid: process.getuid?.() ?? -1,
    owner: ROOT_OWNER,
    dryRun,
    ...(expect === undefined ? {} : { expect }),
  };
  let result;
  try {
    const plan = planInstall(options);
    // The operator sees what would change before anything is written, refused or not.
    if (plan.diff.length > 0) context.ui.data(`${plan.diff.join("\n")}\n`);
    context.ui.info("digest", plan.digest);
    result = applyInstall(plan, options);
  } catch (error) {
    if (!(error instanceof SystemInstallError)) throw error;
    context.ui.error(error.message);
    return EXIT.failure;
  }
  const changes = result.written.length + result.removed.length;
  if (changes === 0) {
    context.ui.success("The system tier is already installed as rendered");
    return EXIT.ok;
  }
  if (dryRun) {
    context.ui.info(
      "dry run",
      `${changes} file(s) would change; nothing written`,
    );
    return EXIT.ok;
  }
  context.ui.success(
    "Installed the system tier",
    `${result.written.length} written, ${result.removed.length} removed; check with ${invocation(context.env)} doctor`,
  );
  return EXIT.ok;
}

export const systemCommand: Command = {
  ...systemSpec,
  run(context) {
    const verb = context.args.positional[0];
    if (verb === "render") return render(context);
    if (verb === "install") return install(context);
    throw new ArgumentError("pmcp system render | install");
  },
};

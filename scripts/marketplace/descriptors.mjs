import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readCatalog } from "../library-skills/catalog.mjs";
import { readManualLibrarySkills } from "../library-skills/manual.mjs";
import { readSkillFiles } from "../library-skills/source.mjs";
import {
  canonicalSkillDirectory,
  libraryPluginId,
  pmcpSkillDirectories,
} from "../library-skills/layout.mjs";
import { readRuntimePluginSsots } from "./runtime-plugin.mjs";

export function marketplaceDescriptors(root) {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const catalog = readCatalog(root);
  const core = {
    id: "pmcp",
    description:
      "Find package skills and use native runtime project configuration.",
    version: manifest.version,
    directories: pmcpSkillDirectories(root),
    bridge: true,
    mod: true,
  };
  const runtimePlugins = readRuntimePluginSsots(root).map(({ ssot }) => ({
    id: ssot.id,
    description: ssot.description,
    version: manifest.version,
    bridge: false,
    runtimePlugin: true,
    ssot,
  }));
  const libraries = catalog.entries.map((entry) => ({
    id: libraryPluginId(entry.productId, entry.line.major),
    description: entry.summary,
    version: entry.delivery.version,
    directory: canonicalSkillDirectory(root, entry.productId, entry.line.major),
    bridge: false,
  }));
  const manual = readManualLibrarySkills(root, catalog).map((pilot) => {
    const [productId, major] = pilot.identity.split("/");
    return {
      id: libraryPluginId(productId, Number(major)),
      description: readSkillFiles(
        canonicalSkillDirectory(root, productId, Number(major)),
      ).skill.description,
      version: "1.0.0",
      directory: canonicalSkillDirectory(root, productId, Number(major)),
      bridge: false,
    };
  });
  const descriptors = [core, ...runtimePlugins, ...libraries, ...manual].sort(
    (a, b) => a.id.localeCompare(b.id),
  );
  if (new Set(descriptors.map((item) => item.id)).size !== descriptors.length)
    throw new Error("Duplicate public plugin identity");
  return { descriptors };
}

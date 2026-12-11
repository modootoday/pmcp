import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { ProjectError } from "./package-rules.js";

export interface RuleSource {
  readonly path: string;
  readonly section: string;
}

export type RuleSources = Readonly<Record<string, RuleSource>>;

interface Citation {
  readonly key: string;
  readonly from: number;
  readonly to: number;
}

const CITATION = /^(.+)#(\d+)(?:-(\d+))?$/u;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/u;
const ITEM = /^(\d+)\.\s/u;

function citation(rel: string, value: unknown): Citation {
  const match = typeof value === "string" ? CITATION.exec(value.trim()) : null;
  if (!match)
    throw new ProjectError(
      `${rel}: inline entry ${JSON.stringify(value)} must be "<source>#<n>" or "<source>#<n>-<m>"`,
    );
  const from = Number(match[2]);
  const to = match[3] === undefined ? from : Number(match[3]);
  if (to < from)
    throw new ProjectError(
      `${rel}: inline range ${match[2]}-${match[3]} runs backwards`,
    );
  return { key: match[1] ?? "", from, to };
}

export function citations(rel: string, inline: unknown): Citation[] {
  const list = Array.isArray(inline) ? inline : [inline];
  return list.map((value) => citation(rel, value));
}

// Top-level ordered-list items under the named heading, through its subheadings, until a
// heading of the same or a higher level. An item runs on through indented and blank lines.
export function numberedItems(
  text: string,
  section: string,
): Map<number, string> | null {
  const lines = text.split("\n");
  let level = 0;
  let start = -1;
  for (const [index, line] of lines.entries()) {
    const heading = HEADING.exec(line);
    if (heading && heading[2] === section) {
      level = heading[1]?.length ?? 0;
      start = index + 1;
      break;
    }
  }
  if (start < 0) return null;
  const items = new Map<number, string>();
  let number = 0;
  let current: string[] = [];
  const close = () => {
    if (number === 0) return;
    while (current.length > 0 && current.at(-1)?.trim() === "") current.pop();
    items.set(number, current.join("\n"));
    number = 0;
    current = [];
  };
  for (const line of lines.slice(start)) {
    const heading = HEADING.exec(line);
    if (heading && (heading[1]?.length ?? 0) <= level) break;
    const item = ITEM.exec(line);
    if (item) {
      close();
      number = Number(item[1]);
      if (items.has(number))
        throw new ProjectError(
          `section ${section} numbers rule ${number} twice`,
        );
      current = [line];
      continue;
    }
    if (number !== 0 && (line === "" || /^\s/u.test(line))) {
      current.push(line);
      continue;
    }
    close();
  }
  close();
  return items;
}

function rangeText(c: Citation): string {
  return c.from === c.to ? `rule ${c.from}` : `rules ${c.from} to ${c.to}`;
}

// The text appended to a projected rule file: each cited range, verbatim, under a heading
// that names its source, so a session reads the rule without opening the source.
export function inlineBlock(
  root: string,
  sources: RuleSources,
  rel: string,
  inline: unknown,
): string {
  const blocks: string[] = [];
  const cache = new Map<string, Map<number, string>>();
  for (const c of citations(rel, inline)) {
    const source = sources[c.key];
    if (source === undefined)
      throw new ProjectError(
        `${rel}: inline source ${c.key} is not declared in [rules.sources]`,
      );
    let items = cache.get(c.key);
    if (items === undefined) {
      const file = join(root, source.path);
      if (!existsSync(file))
        throw new ProjectError(
          `${rel}: inline source ${c.key} reads ${source.path}, which does not exist`,
        );
      const found = numberedItems(readFileSync(file, "utf8"), source.section);
      if (found === null)
        throw new ProjectError(
          `${rel}: ${source.path} has no heading ${JSON.stringify(source.section)}`,
        );
      items = found;
      cache.set(c.key, items);
    }
    const text: string[] = [];
    for (let n = c.from; n <= c.to; n += 1) {
      const item = items.get(n);
      if (item === undefined)
        throw new ProjectError(
          `${rel}: ${c.key} has no rule ${n} under ${JSON.stringify(source.section)} in ${source.path}`,
        );
      text.push(item);
    }
    blocks.push(
      `## ${c.key}, ${rangeText(c)}\n\n<!-- inlined from ${source.path} -->\n\n${text.join("\n")}\n`,
    );
  }
  return blocks.join("\n");
}

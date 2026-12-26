import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseDocument } from "yaml";
import type { HarnessSource } from "../../../../shared/lessons/harness-source";

export type { HarnessSource } from "../../../../shared/lessons/harness-source";

type Entry = { name: string; description: string };

function frontmatter(text: string): { name: string; description: string } | null {
  const header = text.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)?.[1];
  if (!header) return null;
  const document = parseDocument(header);
  if (document.errors.length > 0) return null;
  const name = document.get("name");
  const description = document.get("description");
  if (typeof name !== "string" || name.trim() === "") return null;
  if (typeof description !== "string" || description.trim() === "") return null;
  return { name, description: description.trim() };
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function listFiles(directory: string): string[] {
  try {
    return readdirSync(directory).sort();
  } catch {
    return [];
  }
}

function markdownFiles(root: string, relative: string): string[] {
  const files: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const name of listFiles(dir)) {
      const path = join(dir, name);
      const next = `${prefix}/${name}`;
      if (isDirectory(path)) walk(path, next);
      else if (isFile(path) && name.endsWith(".md")) files.push(next);
    }
  };
  walk(join(root, relative), relative);
  return files.sort();
}

export function createHarnessSource(
  root: string,
  warn: (message: string) => void = () => {},
): HarnessSource {
  const skills = join(root, "skills");
  const readEntries = (directory: string, pattern: (name: string) => boolean, label: string) => {
    const entries: Entry[] = [];
    for (const name of listFiles(directory)) {
      const path = join(directory, name);
      if (!pattern(name) || !isFile(path)) continue;
      let text: string;
      try {
        text = readFileSync(path, "utf8");
      } catch {
        warn(`ハーネスの目次から外しました: ${label}/${name} (読めません)`);
        continue;
      }
      const parsed = frontmatter(text);
      if (!parsed) {
        warn(`ハーネスの目次から外しました: ${label}/${name} (frontmatter を読めません)`);
        continue;
      }
      entries.push(parsed);
    }
    return entries;
  };
  const hasSkills = () => {
    try {
      readdirSync(skills);
      return true;
    } catch {
      return false;
    }
  };
  return {
    root,
    hasSkill(name) {
      if (name === "" || name === "." || name === ".." || /[/\\\0]/.test(name)) return false;
      if (!hasSkills()) return false;
      return isFile(join(skills, name, "SKILL.md"));
    },
    hasSkills,
    readTableOfContents() {
      if (!hasSkills()) return null;
      const skillsList: Entry[] = [];
      const skillNames: string[] = [];
      for (const name of listFiles(skills)) {
        const directory = join(skills, name);
        if (!isDirectory(directory)) continue;
        const file = join(directory, "SKILL.md");
        if (!isFile(file)) continue;
        skillNames.push(name);
        try {
          const parsed = frontmatter(readFileSync(file, "utf8"));
          if (!parsed) {
            warn(
              `ハーネスの目次から外しました: skills/${name}/SKILL.md (frontmatter を読めません)`,
            );
            continue;
          }
          skillsList.push(parsed);
        } catch {
          warn(`ハーネスの目次から外しました: skills/${name}/SKILL.md (読めません)`);
        }
      }
      const agents = readEntries(join(root, "agents"), (name) => name.endsWith(".md"), "agents");
      const guidelines = markdownFiles(root, "guidelines");
      const playbooks = skillNames
        .flatMap((name) => markdownFiles(root, `skills/${name}/references/playbooks`))
        .sort();
      return [...skillsList, ...agents]
        .map(({ name, description }) => `${name} ${description}`)
        .concat(guidelines, playbooks)
        .join("\n");
    },
  };
}

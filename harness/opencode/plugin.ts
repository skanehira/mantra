import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface Markdown {
  meta: Record<string, string>;
  body: string;
}

export function parseMarkdown(text: string): Markdown {
  const lines = text.split("\n");
  if (lines[0] !== "---") return { meta: {}, body: text };
  const end = lines.indexOf("---", 1);
  const meta: Record<string, string> = {};
  for (let i = 1; i < end; i++) {
    const m = lines[i].match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!m) continue;
    const [, key, raw] = m;
    if (/^[>|]-?$/.test(raw)) {
      const block: string[] = [];
      while (i + 1 < end && /^\s+\S/.test(lines[i + 1])) block.push(lines[++i].trim());
      meta[key] = raw.startsWith(">") ? block.join(" ") : block.join("\n");
    } else {
      meta[key] = raw.replace(/^(["'])(.*)\1$/, "$2");
    }
  }
  const body = lines.slice(end + 1).join("\n").replace(/^\n+/, "");
  return { meta, body };
}

export interface SkillFile {
  name: string;
  description: string;
  path: string;
  content: string;
}

export async function readSkills(skillsDir: string): Promise<SkillFile[]> {
  const skills: SkillFile[] = [];
  const entries = await readdir(skillsDir, { withFileTypes: true });
  for (const entry of entries.filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(skillsDir, entry.name, "SKILL.md");
    const text = await readFile(path, "utf8").catch(() => undefined);
    if (text === undefined) continue;
    const { meta, body } = parseMarkdown(text);
    skills.push({ name: meta.name ?? entry.name, description: meta.description ?? "", path, content: body });
  }
  return skills;
}

export interface AgentFile {
  name: string;
  description: string;
  system: string;
}

export async function readAgents(agentsDir: string): Promise<AgentFile[]> {
  const agents: AgentFile[] = [];
  const files = (await readdir(agentsDir)).filter((f) => f.endsWith(".md")).sort();
  for (const file of files) {
    const { meta, body } = parseMarkdown(await readFile(join(agentsDir, file), "utf8"));
    agents.push({ name: meta.name ?? file.replace(/\.md$/, ""), description: meta.description ?? "", system: body });
  }
  return agents;
}

/** OpenCode V2 の SkillEditor と AgentEditor (@opencode/plugin) のうち、このプラグインが使う部分 */
interface ContextLike {
  skill: { transform(fn: (editor: { add(skill: Record<string, unknown>): void }) => void): Promise<unknown> };
  agent: {
    transform(
      fn: (editor: { update(id: string, update: (agent: Record<string, unknown>) => void): void }) => void,
    ): Promise<unknown>;
  };
}

export function createPlugin(root: string) {
  return {
    id: "harness",
    setup: async (ctx: ContextLike) => {
      // transform の中は同期なので、ファイルは登録の前に読んでおく
      const skills = await readSkills(join(root, "skills"));
      const agents = await readAgents(join(root, "agents"));
      await ctx.skill.transform((editor) => {
        for (const s of skills) {
          editor.add({ id: s.name, name: s.name, description: s.description, path: s.path, content: s.content });
        }
      });
      await ctx.agent.transform((editor) => {
        for (const a of agents) {
          editor.update(a.name, (agent) => {
            agent.description = a.description;
            agent.mode = "subagent";
            agent.system = a.system;
          });
        }
      });
    },
  };
}

export default createPlugin(dirname(fileURLToPath(import.meta.url)));

#!/usr/bin/env -S deno run --allow-read --allow-write
/**
 * harness/agents/*.md の原本から、Codex 用のサブエージェントの定義 harness/codex-agents/*.toml を作る。
 *
 * 使い方: deno run -A harness/tools/build-codex-agents.ts
 *        deno run -A harness/tools/build-codex-agents.ts --check
 * 終了コード: 0 = 作った (または一致した) / 1 = 原本が読めない、または一致しない
 */
import { dirname, fromFileUrl, join } from "jsr:@std/path@1";
import { parse } from "jsr:@std/yaml@1";

type Agent = { name: string; description: string; body: string };

function splitFrontmatter(text: string): { data: Record<string, unknown>; body: string } {
  const match = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (!match) throw new Error("frontmatter が無い");
  const data = parse(match[1]);
  if (typeof data !== "object" || data === null) throw new Error("frontmatter が辞書ではない");
  for (const key of ["name", "description"]) {
    const value = (data as Record<string, unknown>)[key];
    if (typeof value !== "string" || value === "") throw new Error(`frontmatter に ${key} が無い`);
  }
  return { data: data as Record<string, unknown>, body: text.slice(match[0].length) };
}

function basicString(value: string): string {
  return JSON.stringify(value).replaceAll("\u007f", "\\u007f");
}

export function developerInstructionsToml(body: string): string {
  if (!body.includes("'''") && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(body)) {
    return `'''\n${body}'''`;
  }
  const escaped = body
    .replaceAll("\\", "\\\\")
    .replaceAll('"""', '""\\"')
    .replaceAll("\u0000", "\\u0000")
    .replaceAll("\u0008", "\\b")
    .replaceAll("\t", "\\t")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\u001f", "\\u001f")
    .replaceAll("\u007f", "\\u007f");
  return `"""\n${escaped}"""`;
}

export function codexAgentToml(agent: Agent): string {
  return [
    `name = ${basicString(agent.name)}`,
    `description = ${basicString(agent.description)}`,
    `developer_instructions = ${developerInstructionsToml(agent.body)}`,
    "",
  ].join("\n");
}

export async function readAgents(root: string): Promise<Agent[]> {
  const agentsDir = join(root, "agents");
  const agents: Agent[] = [];
  const names = new Set<string>();
  const entries = [];
  for await (const entry of Deno.readDir(agentsDir)) {
    if (entry.isFile && entry.name.endsWith(".md")) entries.push(entry.name);
  }
  entries.sort();
  for (const file of entries) {
    const path = join(agentsDir, file);
    let text: string;
    try {
      text = await Deno.readTextFile(path);
    } catch (error) {
      throw new Error(`${path} を読めない: ${(error as Error).message.split("\n")[0]}`);
    }
    let parsed: { data: Record<string, unknown>; body: string };
    try {
      parsed = splitFrontmatter(text);
    } catch (error) {
      throw new Error(`${path}: ${(error as Error).message}`);
    }
    const name = String(parsed.data.name);
    if (names.has(name)) throw new Error(`${path}: name が重複している: ${name}`);
    names.add(name);
    agents.push({ name, description: String(parsed.data.description), body: parsed.body });
  }
  return agents;
}

export async function buildCodexAgents(
  root: string,
): Promise<{ expected: Map<string, string>; extra: string[] }> {
  const agents = await readAgents(root);
  const expected = new Map<string, string>();
  for (const agent of agents) expected.set(`${agent.name}.toml`, codexAgentToml(agent));
  const outDir = join(root, "codex-agents");
  const existing = new Set<string>();
  try {
    for await (const entry of Deno.readDir(outDir)) {
      if (entry.isFile && entry.name.endsWith(".toml")) existing.add(entry.name);
    }
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
  }
  const extra = [...existing].filter((name) => !expected.has(name)).sort();
  return { expected, extra };
}

export async function checkCodexAgents(root: string): Promise<string[]> {
  const outDir = join(root, "codex-agents");
  const { expected, extra } = await buildCodexAgents(root);
  const problems: string[] = [];
  for (const [name, content] of expected) {
    let actual: string | null = null;
    try {
      actual = await Deno.readTextFile(join(outDir, name));
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    }
    if (actual === null) problems.push(`足りない: harness/codex-agents/${name}`);
    else if (actual !== content) problems.push(`食い違う: harness/codex-agents/${name}`);
  }
  for (const name of extra) problems.push(`余っている: harness/codex-agents/${name}`);
  return problems;
}

export async function writeCodexAgents(root: string): Promise<void> {
  const outDir = join(root, "codex-agents");
  const { expected, extra } = await buildCodexAgents(root);
  await Deno.mkdir(outDir, { recursive: true });
  for (const [name, content] of expected) {
    await Deno.writeTextFile(join(outDir, name), content);
  }
  for (const name of extra) await Deno.remove(join(outDir, name));
}

export async function runCodexAgents(root: string, args: string[]): Promise<number> {
  if (args.includes("--check")) {
    const problems = await checkCodexAgents(root);
    if (problems.length > 0) {
      console.error(
        [
          "Codex 用のサブエージェントの定義が原本と一致しません。deno run -A harness/tools/build-codex-agents.ts を実行してコミットしてください。",
          ...problems,
        ].join("\n"),
      );
      return 1;
    }
    return 0;
  }
  await writeCodexAgents(root);
  return 0;
}

async function main(args: string[]): Promise<void> {
  const root = dirname(dirname(fromFileUrl(import.meta.url)));
  const code = await runCodexAgents(root, args);
  if (code !== 0) Deno.exit(code);
}

if (import.meta.main) {
  try {
    await main(Deno.args);
  } catch (error) {
    console.error((error as Error).message);
    Deno.exit(1);
  }
}

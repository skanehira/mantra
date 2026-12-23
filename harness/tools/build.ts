#!/usr/bin/env -S deno run --allow-read --allow-write --allow-run --allow-env
/**
 * src/ の原本から、ランタイムごとのディレクトリ (claude/・codex/・opencode/・dsh/) を生成する。
 *
 * 使い方: deno run -A tools/build.ts
 * 終了コード: 0 = 生成した / 1 = 原本の frontmatter が読めない、または rulesync が失敗した
 */
import { dirname, fromFileUrl, join } from "jsr:@std/path@1";
import yaml from "npm:js-yaml@4";

export const RULESYNC = "npm:rulesync@50.0.0";
export const RUNTIMES = ["claude", "codex", "opencode", "dsh"] as const;

type Target = "claudecode-plugin" | "codexcli-plugin" | "codexcli" | "opencode" | "dsh";
export type RulesyncRun = (args: { target: Target; features: string; inputRoot: string; outDir: string }) => Promise<void>;

const TARGETS: { target: Target; features: string }[] = [
  { target: "claudecode-plugin", features: "skills,subagents" },
  { target: "codexcli-plugin", features: "skills" },
  { target: "codexcli", features: "subagents" },
  { target: "opencode", features: "skills,subagents" },
  { target: "dsh", features: "skills" },
];

function splitFrontmatter(text: string): { data: Record<string, unknown>; body: string } {
  const m = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (!m) throw new Error("frontmatter が無い");
  const data = yaml.load(m[1]);
  if (typeof data !== "object" || data === null) throw new Error("frontmatter が辞書ではない");
  for (const key of ["name", "description"]) {
    const value = (data as Record<string, unknown>)[key];
    if (typeof value !== "string" || value === "") throw new Error(`frontmatter に ${key} が無い`);
  }
  return { data: data as Record<string, unknown>, body: text.slice(m[0].length) };
}

export function findInvalidFrontmatter(files: { path: string; text: string }[]): { path: string; message: string }[] {
  const errors: { path: string; message: string }[] = [];
  for (const { path, text } of files) {
    try {
      splitFrontmatter(text);
    } catch (e) {
      errors.push({ path, message: (e as Error).message.split("\n")[0] });
    }
  }
  return errors;
}

export function dshPresetsPatch(subagentTexts: string[]): string {
  const subagents = subagentTexts.map((text) => {
    const { data, body } = splitFrontmatter(text);
    return { name: String(data.name), description: String(data.description ?? ""), body };
  }).sort((a, b) => a.name.localeCompare(b.name));
  const insert = [
    { id: "agent-preset-registry", name: "@deepseek-ai/dsh-agent-preset-registry", config: { default: "host" } },
    { id: "preset-host", name: "@deepseek-ai/dsh-agent-preset", config: { id: "host", plugins: [] } },
    ...subagents.map((s) => ({
      id: `preset-${s.name}`,
      name: "@deepseek-ai/dsh-agent-preset",
      config: {
        id: s.name,
        description: s.description,
        plugins: [{ id: "persona", name: "@deepseek-ai/dsh-persona", config: { prefix: s.body.replaceAll("{{", "{ {") } }],
      },
    })),
  ];
  const patch = [
    { insert },
    {
      id: "tool-subagent",
      config: { provider: "spawn", toolName: "subagent", allowedAgentPresets: subagents.map((s) => s.name) },
    },
  ];
  return JSON.stringify(patch, null, 2) + "\n";
}

export function codexManifest(root: Record<string, unknown>): Record<string, unknown> {
  return { name: root.name, version: root.version, description: root.description, skills: "./skills/" };
}

async function readSources(root: string): Promise<{ path: string; text: string }[]> {
  const files: { path: string; text: string }[] = [];
  for await (const e of Deno.readDir(join(root, "src/skills"))) {
    if (!e.isDirectory) continue;
    const path = `src/skills/${e.name}/SKILL.md`;
    files.push({ path, text: await Deno.readTextFile(join(root, path)) });
  }
  for await (const e of Deno.readDir(join(root, "src/subagents"))) {
    if (!e.isFile || !e.name.endsWith(".md")) continue;
    const path = `src/subagents/${e.name}`;
    files.push({ path, text: await Deno.readTextFile(join(root, path)) });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

async function copyTree(from: string, to: string, skip: (name: string) => boolean = () => false) {
  await Deno.mkdir(to, { recursive: true });
  for await (const e of Deno.readDir(from)) {
    if (skip(e.name)) continue;
    if (e.isDirectory) await copyTree(join(from, e.name), join(to, e.name), skip);
    else await Deno.copyFile(join(from, e.name), join(to, e.name));
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return false;
    throw e;
  }
}

export async function build(root: string, run: RulesyncRun): Promise<void> {
  const sources = await readSources(root);
  const invalid = findInvalidFrontmatter(sources);
  if (invalid.length > 0) {
    throw new Error(`frontmatter を読めない原本がある:\n${invalid.map((e) => `${e.path}: ${e.message}`).join("\n")}`);
  }

  const tmp = await Deno.makeTempDir({ prefix: "harness-build-" });
  try {
    for (const { target, features } of TARGETS) {
      const outDir = join(tmp, target);
      await Deno.mkdir(outDir, { recursive: true });
      await run({ target, features, inputRoot: join(root, "src"), outDir });
    }

    for (const rt of RUNTIMES) await Deno.remove(join(root, rt), { recursive: true }).catch(() => {});

    const out = (rt: string, ...p: string[]) => join(root, rt, ...p);
    const gen = (target: Target, ...p: string[]) => join(tmp, target, ...p);

    await copyTree(gen("claudecode-plugin", "skills"), out("claude", "skills"));
    await copyTree(gen("claudecode-plugin", "agents"), out("claude", "agents"));
    await copyTree(gen("codexcli-plugin", "skills"), out("codex", "skills"));
    await copyTree(gen("codexcli", ".codex/agents"), out("codex", "agents"));
    await copyTree(gen("claudecode-plugin", "agents"), out("codex", "agents"));
    await copyTree(gen("opencode", ".opencode/skills"), out("opencode", "skills"));
    await copyTree(gen("opencode", ".opencode/agents"), out("opencode", "agents"));
    await Deno.copyFile(join(root, "src/opencode/plugin.ts"), out("opencode", "plugin.ts"));
    await copyTree(gen("dsh", ".dsh/skills"), out("dsh", "skills"));
    await copyTree(gen("claudecode-plugin", "agents"), out("dsh", "agents"));

    const subagents = sources.filter((s) => s.path.startsWith("src/subagents/")).map((s) => s.text);
    await Deno.writeTextFile(out("dsh", "presets.patch.yml"), dshPresetsPatch(subagents));

    const rootManifest = JSON.parse(await Deno.readTextFile(join(root, ".claude-plugin/plugin.json")));
    await Deno.mkdir(out("claude", ".claude-plugin"), { recursive: true });
    await Deno.writeTextFile(out("claude", ".claude-plugin/plugin.json"), JSON.stringify(rootManifest, null, 2) + "\n");
    await Deno.mkdir(out("codex", ".codex-plugin"), { recursive: true });
    await Deno.writeTextFile(
      out("codex", ".codex-plugin/plugin.json"),
      JSON.stringify(codexManifest(rootManifest), null, 2) + "\n",
    );

    for (const rt of RUNTIMES) {
      await copyTree(join(root, "src/guidelines"), out(rt, "guidelines"));
      await copyTree(join(root, "src/scripts"), out(rt, "scripts"));
      for (const f of ["LICENSE", "LICENSE-yomiyasu"]) {
        if (await exists(join(root, f))) await Deno.copyFile(join(root, f), out(rt, f));
      }
    }
  } finally {
    await Deno.remove(tmp, { recursive: true });
  }
}

export const runRulesync: RulesyncRun = async ({ target, features, inputRoot, outDir }) => {
  const { code, stderr, stdout } = await new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      RULESYNC,
      "generate",
      "--input-roots",
      inputRoot,
      "--targets",
      target,
      "--features",
      features,
      "--output-roots",
      outDir,
      "--silent",
    ],
    cwd: dirname(outDir),
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (code !== 0) {
    const decode = (b: Uint8Array) => new TextDecoder().decode(b);
    throw new Error(`rulesync (${target}) が失敗した (終了コード ${code}):\n${decode(stdout)}${decode(stderr)}`);
  }
};

if (import.meta.main) {
  try {
    await build(dirname(dirname(fromFileUrl(import.meta.url))), runRulesync);
  } catch (e) {
    console.error((e as Error).message);
    Deno.exit(1);
  }
}

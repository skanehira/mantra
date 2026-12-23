import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { join } from "jsr:@std/path@1";
import { build, codexManifest, dshPresetsPatch, findInvalidFrontmatter, type RulesyncRun } from "./build.ts";

const reviewImpl = [
  "---",
  "targets:",
  "  - '*'",
  "name: review-impl",
  "description: >-",
  "  統合レビュワー",
  "claudecode:",
  "  model: opus",
  "---",
  "本文 {{ x }} の行",
  "",
].join("\n");

Deno.test("findInvalidFrontmatter_reports_file_without_frontmatter", () => {
  const files = [{ path: "src/skills/x/SKILL.md", text: "# 見出しだけ\n" }];
  assertEquals(findInvalidFrontmatter(files).map((e) => e.path), ["src/skills/x/SKILL.md"]);
});

Deno.test("dshPresetsPatch_defines_registry_default_presets_and_allowed_names_sorted", () => {
  const tech = reviewImpl.replace("review-impl", "tech-investigation").replace("統合レビュワー", "調査");
  const patch = JSON.parse(dshPresetsPatch([tech, reviewImpl]));
  assertEquals(patch, [
    {
      insert: [
        {
          id: "agent-preset-registry",
          name: "@deepseek-ai/dsh-agent-preset-registry",
          config: { default: "host" },
        },
        { id: "preset-host", name: "@deepseek-ai/dsh-agent-preset", config: { id: "host", plugins: [] } },
        {
          id: "preset-review-impl",
          name: "@deepseek-ai/dsh-agent-preset",
          config: {
            id: "review-impl",
            description: "統合レビュワー",
            plugins: [{ id: "persona", name: "@deepseek-ai/dsh-persona", config: { prefix: "本文 { { x }} の行\n" } }],
          },
        },
        {
          id: "preset-tech-investigation",
          name: "@deepseek-ai/dsh-agent-preset",
          config: {
            id: "tech-investigation",
            description: "調査",
            plugins: [{ id: "persona", name: "@deepseek-ai/dsh-persona", config: { prefix: "本文 { { x }} の行\n" } }],
          },
        },
      ],
    },
    {
      id: "tool-subagent",
      config: { provider: "spawn", toolName: "subagent", allowedAgentPresets: ["review-impl", "tech-investigation"] },
    },
  ]);
});

Deno.test("codexManifest_keeps_codex_fields_and_points_skills_dir", () => {
  const root = {
    name: "harness",
    version: "1.2.3",
    description: "説明",
    author: { name: "x" },
    repository: "https://example.com",
    license: "MIT",
  };
  assertEquals(codexManifest(root), { name: "harness", version: "1.2.3", description: "説明", skills: "./skills/" });
});

async function writeFile(path: string, text: string) {
  await Deno.mkdir(join(path, ".."), { recursive: true });
  await Deno.writeTextFile(path, text);
}

async function fixtureRepo(): Promise<string> {
  const root = await Deno.makeTempDir();
  await writeFile(join(root, ".claude-plugin/plugin.json"), JSON.stringify({ name: "harness", version: "0.2.0" }));
  await writeFile(join(root, "src/skills/dev-impl/SKILL.md"), "---\nname: dev-impl\ndescription: 実装\n---\n本文\n");
  await writeFile(join(root, "src/subagents/review-impl.md"), reviewImpl);
  await writeFile(join(root, "src/guidelines/core/tdd.md"), "tdd\n");
  await writeFile(join(root, "src/scripts/check-ac-coverage.ts"), "export {};\n");
  await writeFile(join(root, "src/opencode/plugin.ts"), "export default {};\n");
  await writeFile(join(root, "src/opencode/plugin_test.ts"), "test\n");
  await writeFile(join(root, "LICENSE"), "MIT\n");
  await writeFile(join(root, "LICENSE-yomiyasu"), "MIT\n");
  return root;
}

const fakeRulesync: RulesyncRun = async ({ target, outDir }) => {
  const skill = "---\nname: dev-impl\ndescription: 実装\n---\n本文\n";
  const agent = "---\nname: review-impl\ndescription: 統合レビュワー\n---\n本文\n";
  switch (target) {
    case "claudecode-plugin":
      await writeFile(join(outDir, "skills/dev-impl/SKILL.md"), skill);
      await writeFile(join(outDir, "agents/review-impl.md"), agent);
      break;
    case "codexcli-plugin":
      await writeFile(join(outDir, "skills/dev-impl/SKILL.md"), skill);
      await writeFile(join(outDir, "plugin.json"), "{}");
      break;
    case "codexcli":
      await writeFile(join(outDir, ".codex/agents/review-impl.toml"), 'name = "review-impl"\n');
      break;
    case "opencode":
      await writeFile(join(outDir, ".opencode/skills/dev-impl/SKILL.md"), skill);
      await writeFile(join(outDir, ".opencode/agents/review-impl.md"), agent);
      break;
    case "dsh":
      await writeFile(join(outDir, ".dsh/skills/dev-impl/SKILL.md"), skill);
      break;
  }
};

async function listFiles(dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for await (const e of Deno.readDir(dir)) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory) out.push(...await listFiles(join(dir, e.name), rel));
    else out.push(rel);
  }
  return out.sort();
}

Deno.test("build_writes_each_runtime_directory_with_copies_and_manifests", async () => {
  const root = await fixtureRepo();
  await build(root, fakeRulesync);
  const common = ["LICENSE", "LICENSE-yomiyasu", "guidelines/core/tdd.md", "scripts/check-ac-coverage.ts"];
  assertEquals(
    await listFiles(join(root, "claude")),
    [...common, ".claude-plugin/plugin.json", "agents/review-impl.md", "skills/dev-impl/SKILL.md"].sort(),
  );
  assertEquals(
    await listFiles(join(root, "codex")),
    [
      ...common,
      ".codex-plugin/plugin.json",
      "agents/review-impl.md",
      "agents/review-impl.toml",
      "skills/dev-impl/SKILL.md",
    ].sort(),
  );
  assertEquals(
    await listFiles(join(root, "opencode")),
    [...common, "agents/review-impl.md", "plugin.ts", "skills/dev-impl/SKILL.md"].sort(),
  );
  assertEquals(
    await listFiles(join(root, "dsh")),
    [...common, "agents/review-impl.md", "presets.patch.yml", "skills/dev-impl/SKILL.md"].sort(),
  );
  assertEquals(JSON.parse(await Deno.readTextFile(join(root, "claude/.claude-plugin/plugin.json"))), {
    name: "harness",
    version: "0.2.0",
  });
});

Deno.test("build_removes_outputs_of_deleted_sources", async () => {
  const root = await fixtureRepo();
  await writeFile(join(root, "claude/skills/removed/SKILL.md"), "old\n");
  await build(root, fakeRulesync);
  assertEquals(
    (await listFiles(join(root, "claude"))).filter((f) => f.startsWith("skills/")),
    ["skills/dev-impl/SKILL.md"],
  );
});

Deno.test("build_stops_without_writing_when_frontmatter_is_invalid", async () => {
  const root = await fixtureRepo();
  await writeFile(join(root, "src/subagents/broken.md"), "---\nname: broken\ndescription: mode: x\n---\n本文\n");
  await assertRejects(() => build(root, fakeRulesync), Error, "src/subagents/broken.md");
  await assertRejects(() => Deno.stat(join(root, "claude")), Deno.errors.NotFound);
});

Deno.test("build_stops_without_writing_when_a_subagent_has_no_name", async () => {
  const root = await fixtureRepo();
  await writeFile(join(root, "src/subagents/noname.md"), "---\ndescription: 名前の無い subagent\n---\n本文\n");
  await assertRejects(() => build(root, fakeRulesync), Error, "src/subagents/noname.md");
  await assertRejects(() => Deno.stat(join(root, "claude")), Deno.errors.NotFound);
});

Deno.test("build_stops_without_writing_when_a_subagent_has_no_description", async () => {
  const root = await fixtureRepo();
  await writeFile(join(root, "src/subagents/nodesc.md"), "---\nname: nodesc\n---\n本文\n");
  await assertRejects(() => build(root, fakeRulesync), Error, "src/subagents/nodesc.md");
  await assertRejects(() => Deno.stat(join(root, "claude")), Deno.errors.NotFound);
});

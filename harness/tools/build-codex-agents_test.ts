import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { join } from "jsr:@std/path@1";
import {
  buildCodexAgents,
  checkCodexAgents,
  codexAgentToml,
  developerInstructionsToml,
  readAgents,
  runCodexAgents,
  writeCodexAgents,
} from "./build-codex-agents.ts";

async function withHarness(
  files: Record<string, string>,
  work: (root: string) => Promise<void>,
): Promise<void> {
  const root = await Deno.makeTempDir({ prefix: "harness-codex-agents-" });
  try {
    await Deno.mkdir(join(root, "agents"), { recursive: true });
    for (const [name, text] of Object.entries(files)) {
      await Deno.writeTextFile(join(root, "agents", name), text);
    }
    await work(root);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
}

Deno.test("codex_agent_toml_has_name_description_and_instructions", () => {
  const toml = codexAgentToml({ name: "review-impl", description: "レビュー", body: "本文\n" });
  assertEquals(
    toml,
    'name = "review-impl"\ndescription = "レビュー"\ndeveloper_instructions = \'\'\'\n本文\n\'\'\'\n',
  );
});

Deno.test("developer_instructions_escapes_triple_quotes", () => {
  const toml = developerInstructionsToml("a ''' b");
  assert(toml.startsWith('"""\n'));
  assert(toml.includes("a ''' b"));
});

Deno.test("build_codex_agents_generates_one_toml_per_agent", async () => {
  await withHarness(
    {
      "review.md": "---\nname: review\ndescription: >-\n  見る\n---\n本文\n",
      "notes.txt": "無視する",
    },
    async (root) => {
      const { expected, extra } = await buildCodexAgents(root);
      assertEquals([...expected.keys()], ["review.toml"]);
      assert(expected.get("review.toml")!.includes('name = "review"'));
      assert(expected.get("review.toml")!.includes('description = "見る"'));
      assertEquals(extra, []);
    },
  );
});

Deno.test("build_codex_agents_reports_extra_generated_files", async () => {
  await withHarness(
    { "review.md": "---\nname: review\ndescription: 見る\n---\n" },
    async (root) => {
      await Deno.mkdir(join(root, "codex-agents"), { recursive: true });
      await Deno.writeTextFile(join(root, "codex-agents", "old.toml"), "x");
      const { extra } = await buildCodexAgents(root);
      assertEquals(extra, ["old.toml"]);
    },
  );
});

Deno.test("read_agents_fails_with_reason_when_frontmatter_is_missing", async () => {
  await withHarness({ "broken.md": "本文だけ\n" }, async (root) => {
    await assertRejects(() => readAgents(root), Error, "frontmatter が無い");
  });
});

Deno.test("read_agents_fails_with_reason_when_name_is_missing", async () => {
  await withHarness({ "broken.md": "---\ndescription: 説明\n---\n" }, async (root) => {
    await assertRejects(() => readAgents(root), Error, "frontmatter に name が無い");
  });
});

Deno.test("check_codex_agents_reports_missing_mismatched_and_extra_files", async () => {
  await withHarness(
    { "review.md": "---\nname: review\ndescription: 見る\n---\n本文\n" },
    async (root) => {
      assertEquals(await checkCodexAgents(root), ["足りない: harness/codex-agents/review.toml"]);
      await writeCodexAgents(root);
      assertEquals(await checkCodexAgents(root), []);
      await Deno.writeTextFile(join(root, "codex-agents", "review.toml"), "x");
      await Deno.writeTextFile(join(root, "codex-agents", "old.toml"), "x");
      assertEquals(await checkCodexAgents(root), [
        "食い違う: harness/codex-agents/review.toml",
        "余っている: harness/codex-agents/old.toml",
      ]);
      await writeCodexAgents(root);
      assertEquals(await checkCodexAgents(root), []);
      const listed = (await Array.fromAsync(Deno.readDir(join(root, "codex-agents")))).map(
        (entry) => entry.name,
      );
      assertEquals(listed, ["review.toml"]);
    },
  );
});

Deno.test("write_codex_agents_removes_extra_files", async () => {
  await withHarness(
    { "review.md": "---\nname: review\ndescription: 見る\n---\n" },
    async (root) => {
      await Deno.mkdir(join(root, "codex-agents"), { recursive: true });
      await Deno.writeTextFile(join(root, "codex-agents", "old.toml"), "x");
      await writeCodexAgents(root);
      assertEquals(await checkCodexAgents(root), []);
      const listed = (await Array.fromAsync(Deno.readDir(join(root, "codex-agents")))).map(
        (entry) => entry.name,
      );
      assertEquals(listed, ["review.toml"]);
    },
  );
});

Deno.test("run_codex_agents_exits_1_when_check_fails_and_0_when_it_passes", async () => {
  await withHarness(
    { "review.md": "---\nname: review\ndescription: 見る\n---\n" },
    async (root) => {
      assertEquals(await runCodexAgents(root, ["--check"]), 1);
      assertEquals(await runCodexAgents(root, []), 0);
      assertEquals(await runCodexAgents(root, ["--check"]), 0);
      await Deno.writeTextFile(join(root, "codex-agents", "review.toml"), "x");
      assertEquals(await runCodexAgents(root, ["--check"]), 1);
    },
  );
});

Deno.test("run_codex_agents_rejects_when_an_agent_is_unreadable", async () => {
  await withHarness({ "broken.md": "本文だけ\n" }, async (root) => {
    await assertRejects(() => runCodexAgents(root, ["--check"]), Error, "frontmatter が無い");
  });
});

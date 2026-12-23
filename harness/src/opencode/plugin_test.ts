import { assertEquals } from "jsr:@std/assert@1";
import { join } from "jsr:@std/path@1";
import { createPlugin, parseMarkdown } from "./plugin.ts";

async function makeHarness(): Promise<string> {
  const root = await Deno.makeTempDir();
  await Deno.mkdir(join(root, "skills", "dev-impl"), { recursive: true });
  await Deno.writeTextFile(
    join(root, "skills", "dev-impl", "SKILL.md"),
    "---\nname: dev-impl\ndescription: 実装ループ\nmodel: opus\n---\n\n# dev-impl\n\n本文\n",
  );
  await Deno.mkdir(join(root, "skills", "no-skill-file"));
  await Deno.mkdir(join(root, "agents"));
  await Deno.writeTextFile(
    join(root, "agents", "review-impl.md"),
    "---\nname: review-impl\ndescription: 統合レビュワー\ntools: Read, Grep\n---\n\nレビューする\n",
  );
  return root;
}

Deno.test("frontmatter と本文を分けて読む", () => {
  const md = parseMarkdown("---\nname: a\ndescription: \"x: y\"\n---\n\nbody\n");
  assertEquals(md.meta, { name: "a", description: "x: y" });
  assertEquals(md.body, "body\n");
});

Deno.test("折り返しのブロック (>-) の値を 1 行にまとめる", () => {
  const md = parseMarkdown("---\nname: a\ndescription: >-\n  一行目\n  二行目\nmodel: opus\n---\nbody\n");
  assertEquals(md.meta, { name: "a", description: "一行目 二行目", model: "opus" });
});

Deno.test("setup はハーネスのスキルを足し、subagent を subagent の形で登録する", async () => {
  const root = await makeHarness();
  const addedSkills: unknown[] = [];
  const agents = new Map<string, Record<string, unknown>>();
  const plugin = createPlugin(root);
  await plugin.setup({
    skill: { transform: async (fn) => fn({ add: (s) => addedSkills.push(s) }) },
    agent: {
      transform: async (fn) =>
        fn({
          update: (id, update) => {
            const agent = agents.get(id) ?? {};
            update(agent);
            agents.set(id, agent);
          },
        }),
    },
  });
  assertEquals(addedSkills, [{
    id: "dev-impl",
    name: "dev-impl",
    description: "実装ループ",
    path: join(root, "skills", "dev-impl", "SKILL.md"),
    content: "# dev-impl\n\n本文\n",
  }]);
  assertEquals(agents.get("review-impl"), {
    description: "統合レビュワー",
    mode: "subagent",
    system: "レビューする\n",
  });
});

Deno.test("既定のプラグインは、自分と同じディレクトリの skills と agents を登録する", async () => {
  const root = await makeHarness();
  await Deno.copyFile(new URL("./plugin.ts", import.meta.url), join(root, "plugin.ts"));
  const { default: plugin } = await import(`file://${join(root, "plugin.ts")}`);
  const paths: unknown[] = [];
  await plugin.setup({
    skill: {
      transform: (fn: (e: { add(s: Record<string, unknown>): void }) => void) =>
        Promise.resolve(fn({ add: (s) => paths.push(s.path) })),
    },
    agent: { transform: () => Promise.resolve() },
  });
  assertEquals(paths, [join(root, "skills", "dev-impl", "SKILL.md")]);
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { createHarnessSource } from "./harness-source";

const roots: string[] = [];
function harnessRoot(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "harness-source-"));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    const file = join(root, path);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, content);
  }
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("ハーネスの原本の読み出し", () => {
  it("skills の下に SKILL.md があるディレクトリだけをスキルとして見る", () => {
    const root = harnessRoot({
      "skills/dev-spec/SKILL.md": "---\nname: dev-spec\ndescription: 設計\n---\n本文",
      "skills/no-skill/README.md": "x",
    });
    const source = createHarnessSource(root);
    expect(source.hasSkill("dev-spec")).toBe(true);
    expect(source.hasSkill("no-skill")).toBe(false);
    expect(source.hasSkill("missing")).toBe(false);
    expect(source.hasSkill("../dev-spec")).toBe(false);
  });

  it("skills が無いときはハーネスが無いとして扱う", () => {
    const root = harnessRoot({ "agents/review-impl.md": "---\nname: r\ndescription: d\n---\n" });
    const source = createHarnessSource(root);
    expect(source.hasSkill("dev-spec")).toBe(false);
    expect(source.readTableOfContents()).toBeNull();
  });

  it("目次はスキル・サブエージェントの名前と説明、guidelines からのパスを並べる", () => {
    const root = harnessRoot({
      "skills/dev-spec/SKILL.md": "---\nname: dev-spec\ndescription: >-\n  設計ループ\n---\n",
      "agents/review-impl.md": "---\nname: review-impl\ndescription: レビュー\n---\n",
      "guidelines/core/commit.md": "x",
      "guidelines/core/references/loop.md": "x",
      "guidelines/core/note.txt": "x",
    });
    const source = createHarnessSource(root);
    expect(source.readTableOfContents()).toBe(
      [
        "dev-spec 設計ループ",
        "review-impl レビュー",
        "guidelines/core/commit.md",
        "guidelines/core/references/loop.md",
      ].join("\n"),
    );
  });

  it("目次は guidelines の後に skills の playbooks のパスをパスの順に並べる", () => {
    const root = harnessRoot({
      "skills/dev-spec/SKILL.md": "---\nname: dev-spec\ndescription: 設計\n---\n",
      "skills/dev-spec/references/playbooks/performance.md": "x",
      "skills/dev-spec/references/playbooks/security.md": "x",
      "skills/dev-spec/references/playbooks/note.txt": "x",
      "skills/other/SKILL.md": "---\nname: other\ndescription: 別\n---\n",
      "skills/other/references/playbooks/accessibility.md": "x",
      "skills/empty/SKILL.md": "---\nname: empty\ndescription: 空\n---\n",
      "guidelines/core/a.md": "x",
    });
    const source = createHarnessSource(root);
    expect(source.readTableOfContents()).toBe(
      [
        "dev-spec 設計",
        "empty 空",
        "other 別",
        "guidelines/core/a.md",
        "skills/dev-spec/references/playbooks/performance.md",
        "skills/dev-spec/references/playbooks/security.md",
        "skills/other/references/playbooks/accessibility.md",
      ].join("\n"),
    );
  });

  it("frontmatter が読めないファイルは目次から外し、理由を知らせる", () => {
    const warnings: string[] = [];
    const root = harnessRoot({
      "skills/good/SKILL.md": "---\nname: good\ndescription: 良い\n---\n",
      "skills/broken/SKILL.md": "---\nname: broken\n---\n",
      "agents/raw.md": "frontmatter なし",
      "guidelines/core/a.md": "x",
    });
    const source = createHarnessSource(root, (message) => warnings.push(message));
    expect(source.readTableOfContents()).toBe("good 良い\nguidelines/core/a.md");
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("skills/broken/SKILL.md");
    expect(warnings[1]).toContain("agents/raw.md");
  });
});

import { describe, expect, it, vi } from "vite-plus/test";
import type { SkillCandidates } from "../../../shared/api/skill-candidates";
import { createSkillCompletion, matchSkillCandidates } from "./skill-completion";

const candidates: SkillCandidates = {
  skills: [
    { name: "api-build", sources: ["project"] },
    { name: "dev-impl", sources: ["harness", "global"] },
    { name: "dev-spec", sources: ["harness", "project", "global"] },
    { name: "verify-app", sources: ["global"] },
    { name: "review", sources: ["harness"] },
    { name: "code-review", sources: ["global"] },
  ],
  truncated: false,
};

describe("実装スキルの候補の絞り込み", () => {
  it("名前が打った文字で始まるものを先に、ほかを後に、それぞれ名前の順に並べ、出どころを「・」でつなぐ", () => {
    expect(matchSkillCandidates(candidates.skills, "review")).toEqual([
      { insert: "review", label: "review", description: "ハーネス" },
      { insert: "code-review", label: "code-review", description: "グローバル" },
    ]);
    expect(matchSkillCandidates(candidates.skills, "DEV").map((item) => item.label)).toEqual([
      "dev-impl",
      "dev-spec",
    ]);
    expect(matchSkillCandidates(candidates.skills, "")).toEqual([
      { insert: "api-build", label: "api-build", description: "プロジェクト" },
      {
        insert: "code-review",
        label: "code-review",
        description: "グローバル",
      },
      { insert: "dev-impl", label: "dev-impl", description: "ハーネス・グローバル" },
      {
        insert: "dev-spec",
        label: "dev-spec",
        description: "ハーネス・プロジェクト・グローバル",
      },
      { insert: "review", label: "review", description: "ハーネス" },
      { insert: "verify-app", label: "verify-app", description: "グローバル" },
    ]);
  });

  it("大文字と小文字を区別せずに名前に含む候補だけを返す", () => {
    expect(matchSkillCandidates(candidates.skills, "zzz")).toEqual([]);
    expect(matchSkillCandidates(candidates.skills, "spec").map((item) => item.label)).toEqual([
      "dev-spec",
    ]);
  });
});

describe("実装スキルの候補の読み込み", () => {
  it("読み込み中は案内を返し、届いたら候補を返し、切り詰めたときは下の段の説明を添える", async () => {
    let resolve!: (value: SkillCandidates) => void;
    const completion = createSkillCompletion(
      () =>
        new Promise<SkillCandidates>((done) => {
          resolve = done;
        }),
    );
    const changed = vi.fn();
    completion.subscribe(changed);
    const source = completion.sources[0];
    expect("whole" in source && source.whole).toBe(true);
    expect(source.name).toBe("スキル");
    expect(source.query("")).toEqual({ kind: "message", text: "スキルを読み込んでいます…" });
    resolve({
      skills: [{ name: "dev-impl", sources: ["harness"] }],
      truncated: true,
    });
    await new Promise((done) => setImmediate(done));
    expect(changed).toHaveBeenCalledOnce();
    expect(source.query("dev")).toEqual({
      kind: "items",
      items: [{ insert: "dev-impl", label: "dev-impl", description: "ハーネス" }],
      note: "候補が多いため、先頭 1,000 件に絞りました",
    });
  });

  it("読み込めなかったときは理由を案内として返す", async () => {
    const completion = createSkillCompletion(() => Promise.reject(new Error("つながりません")));
    const source = completion.sources[0];
    expect(source.query("")).toEqual({ kind: "message", text: "スキルを読み込んでいます…" });
    await new Promise((done) => setImmediate(done));
    expect(source.query("")).toEqual({
      kind: "message",
      text: "スキルの一覧を読み込めませんでした: つながりません",
    });
  });
});

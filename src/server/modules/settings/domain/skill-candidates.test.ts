import { describe, expect, it } from "vite-plus/test";
import { mergeSkillCandidates, selectSkillDirectoryNames } from "./skill-candidates";

describe("スキルの置き場所の選び方", () => {
  it("`.` で始まる名前を除き、大文字と小文字を区別しない名前の順 (同じなら文字コードの順) に並べ、上限で切る", () => {
    expect(selectSkillDirectoryNames([".hidden", "beta", "Alpha", "alpha", "gamma"], 3)).toEqual({
      names: ["Alpha", "alpha", "beta"],
      truncated: true,
    });
    expect(selectSkillDirectoryNames([".hidden", "b", "a"], 2)).toEqual({
      names: ["a", "b"],
      truncated: false,
    });
  });
});

describe("スキルの候補のまとめ", () => {
  it("同じ名前は 1 件にまとめ、出どころをハーネス・プロジェクト・グローバルの順に並べ、名前の順に返す", () => {
    expect(
      mergeSkillCandidates([
        { source: "global", names: ["dev-impl", "verify-app", "shared"], truncated: false },
        { source: "harness", names: ["shared", "Dev-Spec"], truncated: true },
        { source: "project", names: ["dev-impl", "verify-app"], truncated: false },
      ]),
    ).toEqual({
      skills: [
        { name: "dev-impl", sources: ["project", "global"] },
        { name: "Dev-Spec", sources: ["harness"] },
        { name: "shared", sources: ["harness", "global"] },
        { name: "verify-app", sources: ["project", "global"] },
      ],
      truncated: true,
    });
  });

  it("スキル名の形に合わない名前は候補にしない", () => {
    expect(
      mergeSkillCandidates([
        {
          source: "global",
          names: ["with space", "ok", "a".repeat(201), "full　width"],
          truncated: false,
        },
      ]),
    ).toEqual({ skills: [{ name: "ok", sources: ["global"] }], truncated: false });
  });

  it("置き場所が 1 つも無ければ空の候補を返す", () => {
    expect(mergeSkillCandidates([])).toEqual({ skills: [], truncated: false });
  });
});

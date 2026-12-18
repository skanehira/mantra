import { describe, expect, it } from "vite-plus/test";
import { checkProposal, improvementKind, parsePaths, strengthOf } from "./improvements";

const files: Record<string, string> = {
  "agents/review-impl.md": "# レビュー\n- 索引を見る\n- 命名を見る\n",
  "agents/dev.md": "# 開発\n",
  "README.md": "# 説明\n同じ\n同じ\n",
};
const read = (path: string) => files[path] ?? null;
const proposal = (edits: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    title: "題",
    body: "本文",
    loosensVerification: false,
    justification: null,
    edits,
    ...extra,
  });
const removeLine = { path: "agents/review-impl.md", op: "replace", old: "- 索引を見る\n", new: "" };

describe("差分の検査", () => {
  it("（US-089）個人の指示の対象のパスの外を変える差分は、当てずに理由を返す", () => {
    const result = checkProposal(
      proposal([{ path: "README.md", op: "replace", old: "# 説明", new: "# 説明書" }]),
      0,
      { target: "personal", paths: parsePaths("agents/"), read },
    );
    expect(result._unsafeUnwrapErr()).toBe(
      "README.md は対象のパスの外のファイルです。対象のパスの中だけを変えてください。",
    );
  });

  it("replace の old が 2 回現れる差分は、当てずに回数を返す", () => {
    const result = checkProposal(
      proposal([{ path: "README.md", op: "replace", old: "同じ", new: "別" }]),
      0,
      { target: "project", paths: [], read },
    );
    expect(result._unsafeUnwrapErr()).toBe(
      "README.md の old は 2 回現れます。ちょうど 1 回だけ現れる文字列にしてください。",
    );
  });

  it("同じファイルへの 2 つの操作は、前の操作の後の中身に当てる", () => {
    const result = checkProposal(
      proposal([
        { path: "agents/dev.md", op: "replace", old: "# 開発\n", new: "# 開発\n- 足す\n" },
        { path: "agents/dev.md", op: "replace", old: "- 足す\n", new: "- 足した\n" },
        { path: "docs/new.md", op: "create", content: "新しい\n" },
      ]),
      0,
      { target: "harness", paths: [], read },
    );
    expect([...result._unsafeUnwrap().changes]).toEqual([
      ["agents/dev.md", { before: "# 開発\n", after: "# 開発\n- 足した\n" }],
      ["docs/new.md", { before: null, after: "新しい\n" }],
    ]);
  });

  it("題が 72 文字を超える差分は、形が合わないとして理由を返す", () => {
    const result = checkProposal(
      proposal([{ path: "docs/a.md", op: "create", content: "a" }], { title: "あ".repeat(73) }),
      0,
      { target: "project", paths: [], read },
    );
    expect(result._unsafeUnwrapErr()).toBe(
      "差分の形が合いません: title 題は 72 文字までにしてください。",
    );
  });
});

describe("検証を緩める改善案", () => {
  it("（US-089）ハーネスのレビューの観点から行を消す差分を AI が申告しなければ、1 回目は根拠を求め、2 回目は印と根拠なしの文を付ける", () => {
    const context = { target: "harness" as const, paths: [], read };
    expect(checkProposal(proposal([removeLine]), 0, context)._unsafeUnwrapErr()).toBe(
      "レビューの観点か検査のファイルから行を消しています。loosensVerification を真にし、その規則が判断を変えていない根拠を justification に書いてください。",
    );
    const second = checkProposal(proposal([removeLine]), 1, context)._unsafeUnwrap().proposal;
    expect([second.loosensVerification, second.justification]).toEqual([
      true,
      "(根拠が示されていません)",
    ]);
  });

  it("AI が根拠付きで申告した差分は、そのままの根拠で通す", () => {
    const result = checkProposal(
      proposal([removeLine], { loosensVerification: true, justification: "60 日で指摘 0 件" }),
      0,
      { target: "harness", paths: [], read },
    )._unsafeUnwrap().proposal;
    expect([result.loosensVerification, result.justification]).toEqual([true, "60 日で指摘 0 件"]);
  });

  it.each([
    ["プロジェクトの同じパス", "project", removeLine],
    [
      "ハーネスの検査でないファイル",
      "harness",
      { ...removeLine, path: "agents/dev.md", old: "# 開発\n" },
    ],
    [
      "ハーネスの検査のファイルに行を足すだけ",
      "harness",
      { ...removeLine, new: "- 索引を見る\n- 実行計画を見る\n" },
    ],
  ] as const)("%s は、検証を緩める印を付けない", (_name, target, edit) => {
    const result = checkProposal(proposal([edit]), 0, { target, paths: [], read });
    expect(result._unsafeUnwrap().proposal.loosensVerification).toBe(false);
  });

  it.each(["scripts/lint.ts"])("ハーネスの %s を消す差分には、検証を緩める印が要る", (path) => {
    const result = checkProposal(proposal([{ path, op: "delete" }]), 0, {
      target: "harness",
      paths: [],
      read: (p) => (p === path ? "exit 1\n" : null),
    });
    expect(result.isErr()).toBe(true);
  });
});

describe("改善の種類と、反映した形", () => {
  it.each([
    [{ status: "recurred", kind: "scope", ruleStatus: "absent" }, "strengthen"],
    [{ status: "ready", kind: "praised", ruleStatus: "none" }, "praise"],
    [{ status: "ready", kind: "scope", ruleStatus: "not_followed" }, "enforce"],
    [{ status: "ready", kind: "scope", ruleStatus: "absent" }, "add"],
    [{ status: "ready", kind: "scope", ruleStatus: "wrong" }, "add"],
  ] as const)("%o は %s の改善案にする", (lesson, kind) => {
    expect(improvementKind(lesson)).toBe(kind);
  });

  it.each([
    ["add", ["hooks/a.sh"], "text"],
    ["praise", ["agents/review-impl.md"], "text"],
    ["enforce", ["agents/review-impl.md"], "review"],
    ["enforce", ["agents/review-impl.md", "hooks/a.sh"], "check"],
    ["strengthen", ["agents/review-db.md"], "review"],
    ["enforce", ["skills/dev/scripts/a.sh"], "check"],
    ["enforce", ["guidelines/core/a.md"], "text"],
  ] as const)("%s で %o を変えた改善案は、教訓に %s を書く", (kind, paths, strength) => {
    expect(strengthOf(kind, paths)).toBe(strength);
  });
});

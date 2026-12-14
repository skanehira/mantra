import { describe, expect, it } from "vite-plus/test";
import {
  checkProposal,
  compareMetrics,
  day,
  improvementKind,
  judgeWatch,
  parsePaths,
  revertBody,
  strengthOf,
  watchAction,
} from "./improvements";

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
    ["revert", ["hooks/a.sh"], null],
  ] as const)("%s で %o を変えた改善案は、教訓に %s を書く", (kind, paths, strength) => {
    expect(strengthOf(kind, paths)).toBe(strength);
  });
});

const ratio = (numerator: number, denominator: number) => ({ numerator, denominator, value: null });
const average = (total: number, count: number) => ({ total, count, value: null });
function row(
  values: Partial<{
    merged: [number, number];
    rework: [number, number];
    rejection: [number, number];
    revision: [number, number];
    parked: [number, number];
    nudged: [number, number];
    rounds: [number, number];
    high: [number, number];
  }>,
) {
  const r = (value: [number, number] | undefined) => ratio(...(value ?? [0, 0]));
  const a = (value: [number, number] | undefined) => average(...(value ?? [0, 0]));
  return {
    pairs: {
      autonomy: { mergedWithoutIntervention: r(values.merged), rework: r(values.rework) },
      designQuality: { rejection: r(values.rejection), mergeConfirmRevision: r(values.revision) },
      stopping: { parked: r(values.parked), nudged: r(values.nudged) },
      review: { rounds: a(values.rounds), firstRoundHigh: a(values.high) },
    },
  };
}

describe("反映した改善を見張る", () => {
  it("（US-089）反映の前後で割合が悪い向きにちょうど 0.10 動くと、悪くなった指標として前後の値を返す", () => {
    expect(
      compareMetrics([row({ rejection: [2, 10] })], [row({ rejection: [3, 10] })]).worsened,
    ).toEqual([{ metric: "designQuality.rejection", before: 0.2, after: 0.3 }]);
  });

  it("人の介入なしで merge した割合は、下がったときだけ悪くなったとみなす", () => {
    expect(compareMetrics([row({ merged: [8, 10] })], [row({ merged: [7, 10] })]).worsened).toEqual(
      [{ metric: "autonomy.mergedWithoutIntervention", before: 0.8, after: 0.7 }],
    );
    expect(compareMetrics([row({ merged: [7, 10] })], [row({ merged: [9, 10] })]).worsened).toEqual(
      [],
    );
  });

  it("割合の動きが 0.10 に届かなければ、悪くなったとみなさない", () => {
    expect(compareMetrics([row({ parked: [20, 100] })], [row({ parked: [29, 100] })])).toEqual({
      compared: 1,
      worsened: [],
    });
  });

  it("版の行ごとの分子と分母を足し合わせ、どちらかの期間で 10 未満の指標は比べない", () => {
    expect(
      compareMetrics(
        [row({ nudged: [0, 5] }), row({ nudged: [0, 5] }), row({ rounds: [9, 9] })],
        [row({ nudged: [1, 5] }), row({ nudged: [1, 5] }), row({ rounds: [30, 10] })],
      ),
    ).toEqual({
      compared: 1,
      worsened: [{ metric: "stopping.nudged", before: 0, after: 0.2 }],
    });
  });

  it.each([
    ["30% 増える", [10, 10], [13, 10], true],
    ["30% に届かない", [10, 10], [12.9, 10], false],
    ["前が 0 で後が 0.5", [0, 10], [5, 10], true],
    ["前が 0 で後が 0.5 に届かない", [0, 10], [4, 10], false],
  ] as const)("平均が %s とき、悪くなったか", (_name, before, after, worse) => {
    const result = compareMetrics([row({ high: [...before] })], [row({ high: [...after] })]);
    expect(result.worsened.length > 0).toBe(worse);
  });

  it("比べられた指標が無ければ、反映から 14 日になるまでは判定を書かず、14 日で件数がそろわなかったと書く", () => {
    expect(judgeWatch(0, 14 * day - 1, [], [])).toBeNull();
    expect(judgeWatch(0, 14 * day, [], [])).toEqual({
      judgedAt: 14 * day,
      worsened: [],
      revertError: null,
      note: "比べられる件数がそろいませんでした",
    });
  });

  it.each([
    [{ appliedAt: 0, watchResult: null }, 7 * day - 1, "none"],
    [{ appliedAt: 0, watchResult: null }, 7 * day, "judge"],
    [
      { appliedAt: 0, watchResult: { judgedAt: 1, worsened: [], revertError: null, note: null } },
      8 * day,
      "none",
    ],
    [
      { appliedAt: 0, watchResult: { judgedAt: 1, worsened: [], revertError: "失敗", note: null } },
      8 * day,
      "retry",
    ],
  ] as const)("反映 %o を %d に見ると %s", (improvement, now, action) => {
    expect(watchAction(improvement, now)).toBe(action);
  });

  it("戻す改善案の本文に、悪くなった指標の名前と前後の値を並べる", () => {
    expect(
      revertBody([
        { metric: "designQuality.rejection", before: 0.2, after: 0.35 },
        { metric: "review.rounds", before: 1.5, after: 2 },
      ]),
    ).toBe("- 設計の差し戻しの割合: 20% → 35%\n- レビューの周回数: 1.5 → 2.0");
  });
});

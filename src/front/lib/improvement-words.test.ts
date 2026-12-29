import { describe, expect, it } from "vite-plus/test";
import type { ProposalEvent, RoundEvent } from "../../shared/api/improvements";
import {
  adoptLabel,
  canAdoptOrReject,
  canComment,
  commentEmptyText,
  conflictResolvedDescription,
  conflictResolvedTitle,
  emptyMessage,
  failureText,
  fileChange,
  fileViewNote,
  improvementStateWords,
  inputLabels,
  inputPlaceholders,
  kindWords,
  parseBackground,
  proposalEventWords,
  quoteHeading,
  rangeText,
  rejectEmptyHint,
  commentEmptyHint,
  roundEventWords,
  roundKindText,
  roundStepCountText,
  roundStepName,
  roundStepStateWords,
  targetWords,
} from "./improvement-words";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
const roundEvent = (event: DistributiveOmit<RoundEvent, "id" | "at">): RoundEvent =>
  ({ id: "e1", at: 100, ...event }) as RoundEvent;

const proposalEvent = (
  event: ProposalEvent["event"],
  improvement: Partial<ProposalEvent["improvement"]> = {},
): ProposalEvent => ({
  id: "p1",
  at: 100,
  improvement: {
    id: "imp1",
    title: "索引の確認を足す",
    source: "lessons",
    target: "harness",
    project: null,
    repository: "owner/harness",
    state: "open",
    ...improvement,
  },
  event,
});

describe("直す先と変え方の言葉", () => {
  it("直す先ごとに、画面に出す名前とリポジトリを返す", () => {
    const base = {
      source: "lessons" as const,
      repository: "owner/harness",
      project: null,
    };
    expect(targetWords({ ...base, target: "harness" })).toEqual({
      full: "AI の開発手順",
      short: "AI の開発手順",
      where: "このアプリの harness/",
      note: "このアプリの harness/",
    });
    expect(targetWords({ ...base, target: "personal" }).full).toBe("あなたの共通の指示");
    expect(
      targetWords({
        ...base,
        target: "project",
        project: { id: "p", name: "在庫" },
        repository: "在庫",
      }),
    ).toEqual({
      full: "プロジェクト 在庫 の設計書・規約",
      short: "在庫 の設計書・規約",
      where: "在庫",
      note: "在庫",
    });
    expect(targetWords({ ...base, source: "criteria", target: "app" })).toEqual({
      full: "改善案を作る基準",
      short: "改善案を作る基準",
      where: "このアプリの docs/improvement-criteria.md",
      note: "このアプリの docs/improvement-criteria.md",
    });
    expect(targetWords({ ...base, target: "app" })).toEqual({
      full: "このアプリ",
      short: "このアプリ",
      where: "owner/harness",
      note: "このアプリのリポジトリ",
    });
  });

  it.each([
    ["add", "wrong", "規約を直す"],
    ["add", "absent", "規約を足す"],
    ["enforce", "not_followed", "規約を守られる形にする"],
    ["praise", "none", "認められた進め方を書く"],
  ] as const)("%s で規約が %s なら %s", (kind, ruleStatus, name) => {
    expect(kindWords(kind, { ruleStatus, strength: "none" }).name).toBe(name);
  });

  it("一段強くする案は、いまの形の言葉を説明に入れる", () => {
    expect(kindWords("strengthen", { ruleStatus: "absent", strength: "review" }).description).toBe(
      "反映した後にも同じことが起きたので、いまの形 (レビューの観点) より強い形にします",
    );
  });

  it("ファイルの変わり方は、0 の側の行数を書かない", () => {
    const line = (kind: "add" | "del") => ({ kind, oldNo: null, newNo: null, text: "" });
    expect(
      fileChange({
        path: "a.md",
        status: "added",
        binary: false,
        hunks: [
          { oldStart: 0, oldLines: 0, newStart: 1, newLines: 2, lines: [line("add"), line("add")] },
        ],
      }),
    ).toBe("新しいファイル、追加 2 行");
  });

  it("改善案の状態と操作できるかは、状態と返信中かの組で決まる", () => {
    expect(improvementStateWords("open")).toEqual({ text: "レビュー待ち", tone: "muted" });
    expect(improvementStateWords("adopted")).toEqual({ text: "採用済み", tone: "done" });
    expect(improvementStateWords("applying")).toEqual({
      text: "反映しています",
      tone: "doing-strong",
    });
    expect(improvementStateWords("applied")).toEqual({ text: "反映しました", tone: "done" });
    expect(improvementStateWords("rejected")).toEqual({ text: "却下しました", tone: "muted" });
    const items = [{ replying: false }];
    expect(canAdoptOrReject({ state: "open", items })).toBe(true);
    expect(canAdoptOrReject({ state: "adopted", items })).toBe(true);
    expect(canAdoptOrReject({ state: "open", items: [{ replying: true }] })).toBe(false);
    expect(canAdoptOrReject({ state: "applying", items })).toBe(false);
    expect(canAdoptOrReject({ state: "rejected", items })).toBe(false);
    expect(canComment({ state: "open" }, { replying: false })).toBe(true);
    expect(canComment({ state: "adopted" }, { replying: false })).toBe(true);
    expect(canComment({ state: "open" }, { replying: true })).toBe(false);
    expect(canComment({ state: "applying" }, { replying: false })).toBe(false);
    expect(adoptLabel({ state: "adopted" })).toBe("採用を取り消す");
    expect(adoptLabel({ state: "open" })).toBe("採用する");
  });

  it("行範囲と失敗の文を組み立てる", () => {
    expect(rangeText({ start: 58, end: 59 })).toBe("行 58〜59");
    expect(rangeText({ start: 58, end: 58 })).toBe("行 58");
    expect(
      failureText({
        repository: "owner/harness",
        path: "a.md",
        range: { start: 1, end: 2 },
        itemId: "i",
        reason: "push を拒まれました",
      }),
    ).toBe("push を拒まれました — owner/harness の a.md — 行 1〜2");
  });
});

describe("改善案の進捗のできごとの言葉", () => {
  it.each([
    ["daily", "毎日の回"],
    ["urgent", "急ぎの回"],
    ["manual", "手動の回"],
    ["retry", "やり直しの回"],
  ] as const)("回の種類 %s は %s と書く", (kind, text) => {
    expect(roundKindText(kind)).toBe(text);
  });

  it.each([
    ["pick", "会話から教訓を拾う"],
    ["summarize", "教訓をまとめる"],
    ["propose", "改善案を作る"],
  ] as const)("手順 %s は %s と書く", (step, text) => {
    expect(roundStepName(step)).toBe(text);
  });

  it.each([
    ["done", "完了", "muted"],
    ["doing", "進行中", "doing-strong"],
    ["interrupted", "中断", "wait"],
    ["pending", "未着手", "muted"],
    ["skipped", "行わない", "muted"],
  ] as const)("手順の状態 %s は %s と書く", (state, text, tone) => {
    expect(roundStepStateWords(state)).toEqual({ text, tone });
  });

  it("手順の件数は完了・進行中・中断のときだけ書く", () => {
    expect(roundStepCountText({ state: "done", done: 12, total: 12 })).toBe("12 / 12 件");
    expect(roundStepCountText({ state: "doing", done: 3, total: 8 })).toBe("3 / 8 件");
    expect(roundStepCountText({ state: "interrupted", done: 1, total: 4 })).toBe("1 / 4 件");
    expect(roundStepCountText({ state: "pending", done: 0, total: 0 })).toBe("");
    expect(roundStepCountText({ state: "skipped", done: 0, total: 0 })).toBe("");
  });

  it.each<[string, RoundEvent, { text: string; wait: boolean }]>([
    [
      "picked は拾った候補の件数を書く",
      roundEvent({ kind: "picked", conversationId: "c1", title: "注文 CSV", candidates: 2 }),
      { text: "会話「注文 CSV」から教訓を 2 件拾いました", wait: false },
    ],
    [
      "picked で候補が 0 件なら見つからなかったと書く",
      roundEvent({ kind: "picked", conversationId: "c1", title: null, candidates: 0 }),
      { text: "会話「(題名なし)」から教訓は見つかりませんでした", wait: false },
    ],
    [
      "pick_failed は失敗の理由を wait の色で書く",
      roundEvent({
        kind: "pick_failed",
        conversationId: "c1",
        title: "",
        reason: "エージェントに接続できませんでした。",
      }),
      {
        text: "会話「(題名なし)」の教訓を拾えませんでした: エージェントに接続できませんでした。",
        wait: true,
      },
    ],
    [
      "summarized は候補と教訓の件数を書く",
      roundEvent({ kind: "summarized", candidates: 100, lessons: 12 }),
      { text: "教訓の候補 100 件を 12 件の教訓にまとめました", wait: false },
    ],
    [
      "summarize_failed は失敗の理由を wait の色で書く",
      roundEvent({ kind: "summarize_failed", candidates: 4, reason: "まとめられませんでした" }),
      { text: "教訓の候補 4 件をまとめられませんでした: まとめられませんでした", wait: true },
    ],
    [
      "proposal_created は教訓の件数と改善案の題を書く",
      roundEvent({ kind: "proposal_created", improvementId: "i1", title: "案", lessons: 2 }),
      { text: "教訓 2 件から改善案「案」を作りました", wait: false },
    ],
    [
      "proposal_attached は既存の改善案に足した教訓の件数を書く",
      roundEvent({ kind: "proposal_attached", improvementId: "i1", title: "案", lessons: 1 }),
      { text: "既存の改善案「案」に教訓 1 件を足しました", wait: false },
    ],
    [
      "lesson_skipped は除外の理由を書く",
      roundEvent({
        kind: "lesson_skipped",
        lessonId: "l1",
        statement: "造語を作らない",
        reason: "既存の規約と同じ内容です",
      }),
      { text: "教訓「造語を作らない」を除外しました: 既存の規約と同じ内容です", wait: false },
    ],
    [
      "proposal_failed は教訓があればほかの件数も書く",
      roundEvent({
        kind: "proposal_failed",
        lesson: "造語を作らない",
        lessons: 3,
        reason: "作れませんでした",
      }),
      {
        text: "教訓「造語を作らない」ほか 2 件から改善案を作れませんでした: 作れませんでした",
        wait: true,
      },
    ],
    [
      "proposal_failed で教訓が 1 件ならほかを付けない",
      roundEvent({
        kind: "proposal_failed",
        lesson: "造語を作らない",
        lessons: 1,
        reason: "作れませんでした",
      }),
      { text: "教訓「造語を作らない」から改善案を作れませんでした: 作れませんでした", wait: true },
    ],
    [
      "proposal_failed で教訓が無ければ理由だけを書く",
      roundEvent({
        kind: "proposal_failed",
        lesson: null,
        lessons: null,
        reason: "作れませんでした",
      }),
      { text: "改善案を作れませんでした: 作れませんでした", wait: true },
    ],
    [
      "criteria_changed は基準を見直して作った改善案の題を書く",
      roundEvent({ kind: "criteria_changed", improvementId: "i1", title: "基準の案" }),
      { text: "改善案を作る基準を見直して、改善案「基準の案」を作りました", wait: false },
    ],
    [
      "criteria_unchanged は変える点が無かったと書く",
      roundEvent({ kind: "criteria_unchanged" }),
      { text: "改善案を作る基準を見直しました。変える点はありませんでした", wait: false },
    ],
    [
      "criteria_failed は失敗の理由を wait の色で書く",
      roundEvent({ kind: "criteria_failed", reason: "読めませんでした" }),
      { text: "改善案を作る基準を見直せませんでした: 読めませんでした", wait: true },
    ],
  ])("回のできごと: %s", (_label, event, expected) => {
    expect(roundEventWords(event)).toEqual(expected);
  });

  it.each<[string, ProposalEvent, ReturnType<typeof proposalEventWords>]>([
    [
      "created は改善案ができたことと直す先を書く",
      proposalEvent({ kind: "created", lessons: 2 }),
      {
        text: "改善案「索引の確認を足す」ができました",
        tone: null,
        where: "AI の開発手順",
        detail: null,
        failures: [],
      },
    ],
    [
      "created で基準からなら直す先を改善案を作る基準と書く",
      proposalEvent({ kind: "created", lessons: null }, { source: "criteria", target: "app" }),
      {
        text: "改善案「索引の確認を足す」ができました",
        tone: null,
        where: "改善案を作る基準",
        detail: null,
        failures: [],
      },
    ],
    [
      "lessons_added は足した教訓の件数を書く",
      proposalEvent({ kind: "lessons_added", lessons: 1 }),
      {
        text: "改善案「索引の確認を足す」に教訓を 1 件足しました",
        tone: null,
        where: null,
        detail: null,
        failures: [],
      },
    ],
    [
      "adopted は改善案を採用したと書く",
      proposalEvent({ kind: "adopted" }),
      {
        text: "改善案「索引の確認を足す」を採用しました",
        tone: null,
        where: null,
        detail: null,
        failures: [],
      },
    ],
    [
      "unadopted は改善案の採用を取り消したと書く",
      proposalEvent({ kind: "unadopted" }),
      {
        text: "改善案「索引の確認を足す」の採用を取り消しました",
        tone: null,
        where: null,
        detail: null,
        failures: [],
      },
    ],
    [
      "rejected は改善案を却下したことと理由を書く",
      proposalEvent({ kind: "rejected", reason: "要らない" }),
      {
        text: "改善案「索引の確認を足す」を却下しました",
        tone: null,
        where: null,
        detail: "理由: 要らない",
        failures: [],
      },
    ],
    [
      "apply_started は反映している変更の件数を書く",
      proposalEvent({ kind: "apply_started", count: 2 }),
      {
        text: "改善案「索引の確認を足す」の変更 2 件を反映しています",
        tone: null,
        where: null,
        detail: null,
        failures: [],
      },
    ],
    [
      "apply_succeeded は done の色で反映した件数を書く",
      proposalEvent({ kind: "apply_succeeded", count: 2 }),
      {
        text: "改善案「索引の確認を足す」の変更 2 件を反映しました",
        tone: "done",
        where: null,
        detail: null,
        failures: [],
      },
    ],
    [
      "apply_failed は wait の色で失敗の一覧を書く",
      proposalEvent({
        kind: "apply_failed",
        failures: [
          {
            repository: "owner/harness",
            path: "a.md",
            range: { start: 1, end: 2 },
            itemId: "i1",
            reason: "push を拒まれました",
          },
        ],
      }),
      {
        text: "改善案「索引の確認を足す」の反映に失敗しました",
        tone: "wait",
        where: null,
        detail: null,
        failures: ["push を拒まれました — owner/harness の a.md — 行 1〜2"],
      },
    ],
    [
      "conflict_resolved は wait の色で直したパスを書く",
      proposalEvent({ kind: "conflict_resolved", path: "a.md" }),
      {
        text: "改善案「索引の確認を足す」の「a.md」のコンフリクトを自動で直して提案しなおしました",
        tone: "wait",
        where: null,
        detail: null,
        failures: [],
      },
    ],
    [
      "diff_fixed は AI が直したパスを書く",
      proposalEvent({ kind: "diff_fixed", path: "a.md" }),
      {
        text: "改善案「索引の確認を足す」の「a.md」の差分を AI が直して提案しなおしました",
        tone: null,
        where: null,
        detail: null,
        failures: [],
      },
    ],
  ])("改善案のできごと: %s", (_label, event, expected) => {
    expect(proposalEventWords(event)).toEqual(expected);
  });
});

describe("引用とファイル全体とコメントの言葉", () => {
  it("引用の見出しは行範囲か 1 行か背景で変わる", () => {
    expect(quoteHeading({ source: "diff", path: "a.md", start: 58, end: 59, lines: ["a"] })).toBe(
      "行 58〜59 を引用",
    );
    expect(quoteHeading({ source: "file", path: "a.md", start: 58, end: 58, lines: ["a"] })).toBe(
      "行 58 を引用",
    );
    expect(quoteHeading({ source: "background", lines: ["a"] })).toBe("変更の背景を引用");
  });

  it("入力欄のラベルと placeholder と空のときの案内の文を返す", () => {
    expect(inputLabels).toEqual({
      comment: "コメント",
      rejectReason: "却下の理由 (必須)",
      failureChat: "失敗を AI と直す",
      pickLimit: "拾う会話の件数",
    });
    expect(inputPlaceholders).toEqual({
      comment: "コメントを書く",
      rejectReason: "却下の理由 (必須)",
      failureChat: "失敗の原因や直し方を AI に書く",
      pickLimit: "空なら全部",
      pickLimitStopped: "件数 (必須)",
    });
    expect(commentEmptyText).toBe("まだコメントはありません。コメントを書くと、AI が返信します");
    expect(commentEmptyHint).toBe("コメントを書くと送れる");
    expect(rejectEmptyHint).toBe("理由を書くと却下できる");
    expect(emptyMessage()).toBe(
      "完了した会話から教訓を拾い、同じ教訓が別々の会話で 2 回見つかると、改善案になります。04:00 を待たずに作るときは「今すぐまとめる」を押します。",
    );
    expect(conflictResolvedTitle).toBe("コンフリクトを自動で直して提案しなおしました");
    expect(conflictResolvedDescription).toBe(
      "最新の内容に合わせて差分を直しました。ぶつかった箇所を含めた差分と、直した理由を変更背景に書いています。読んでから改善案を採用するか却下するかを選んでください",
    );
  });

  it("変更の背景は箇条書きの項目と下の行に分けて読む", () => {
    expect(
      parseBackground(
        [
          "- **索引を確かめる**",
          "  当てはまる場面: 検索を足すとき",
          "  根拠 (在庫の会話): 索引が無かった",
          "",
          "直した理由: 衝突を直した",
        ].join("\n"),
      ),
    ).toEqual([
      {
        statement: "索引を確かめる",
        lines: [
          { label: "当てはまる場面", value: "検索を足すとき" },
          { label: "根拠 (在庫の会話)", value: "索引が無かった" },
        ],
      },
      { statement: "直した理由", lines: [{ label: null, value: "衝突を直した" }] },
    ]);
  });

  it("ファイル全体の注記は変更後のファイルと削除したファイルで書き分ける", () => {
    expect(fileViewNote(12, false)).toBe(
      "ファイル全体 · 12 行 (変更後のファイル。削除した行は元の位置に差し込む)",
    );
    expect(fileViewNote(3, true)).toBe("ファイル全体 · 3 行 (変更前のファイル)");
    expect(fileViewNote(0, false)).toBe("ファイル全体 · 0 行");
    expect(fileViewNote(0, true)).toBe("ファイル全体 · 0 行");
  });
});

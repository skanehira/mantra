import { describe, expect, it } from "vite-plus/test";
import type { ColumnName, InboxCard } from "../../../shared/inbox/schema";
import { card } from "../../lib/inbox.test-support";
import { cardItem, cardStatus, cardUrl, implementingWell } from "./inbox-board";
import { fullMotion } from "../working-line";

const now = 3_600_000;
const workTime = { workTimeMs: 660_000, growingSince: null };
const activity = {
  stage: "implement" as const,
  stageLabel: "実装",
  lastAction: "Bash(npm test)",
  lastActionAt: now,
};
const env = (at = now) => ({
  now: at,
  showProject: true,
  runnerConnected: true,
  colorOf: () => "",
  motion: fullMotion,
  schedule: () => () => {},
});

describe("カードの状況の欄の文", () => {
  const conversation = (patch: Partial<InboxCard> = {}) =>
    card({
      sign: "working",
      section: "working",
      reason: "working",
      stage: null,
      status: "",
      ...patch,
    });

  it.each<[string, ColumnName, Partial<InboxCard>, string]>([
    [
      "応答の作業中は工程と作業時間と最後にしたこと",
      "reply",
      { reason: "working", status: "", activity, workTime },
      "実装 11分 · Bash(npm test)",
    ],
    [
      "設計の作業中は工程と作業時間と最後にしたこと",
      "design",
      { reason: "working", status: "", activity, workTime },
      "実装 11分 · Bash(npm test)",
    ],
    [
      "作業中でない応答のカードは状況の文",
      "reply",
      {
        sign: "waiting",
        reason: "background_finished",
        status: "裏の作業が終わり、続きを進めています",
        activity,
      },
      "裏の作業が終わり、続きを進めています",
    ],
    [
      "要対応のカードは状況の文",
      "urgent",
      { sign: "instruction", reason: "turn_ended", status: "CI の失敗を直します", activity },
      "CI の失敗を直します",
    ],
    [
      "スレッドの回答は前置きを付ける",
      "reply",
      {
        sign: "waiting",
        reason: "background_waiting",
        status: "実装の空きを待つ",
        threadAnswers: 2,
      },
      "スレッドの回答 2 件 · 実装の空きを待つ",
    ],
    [
      "PR の待ちのカードは PR の段階の行",
      "pr",
      { sign: "waiting", reason: "pr_waiting", status: "", pullRequests: "PR #12 · CI の実行中" },
      "PR #12 · CI の実行中",
    ],
    [
      "PR の作業中のカードは工程と作業時間と最後にしたこと",
      "pr",
      {
        sign: "working",
        reason: "working",
        status: "",
        workTime,
        activity: { ...activity, stage: "pr", stageLabel: "PR" },
      },
      "PR 11分 · Bash(npm test)",
    ],
    [
      "PR の作業中でないカードは状況の文",
      "pr",
      {
        sign: "working",
        reason: "background_waiting",
        status: "裏の作業を待っています: サブエージェント 1 体",
        pullRequests: "PR #12 · CI の実行中",
        activity,
      },
      "裏の作業を待っています: サブエージェント 1 体",
    ],
    [
      "実装のカードは進行中のタスクの題名",
      "implement",
      { reason: "working", tree: { task: "レビューと修正", startedAt: now - 111 * 60_000 } },
      "レビューと修正",
    ],
    [
      "進捗の無い実装中のカードは工程と作業時間",
      "implement",
      { reason: "working", status: "", activity, workTime },
      "実装 11分",
    ],
    [
      "終了したカードは工程の名前と作業にかかった時間",
      "done",
      {
        sign: "done",
        section: null,
        reason: null,
        stageLabel: "完了",
        stageChangedAt: now - 7_200_000,
        workDurationMs: 7_200_000,
      },
      "完了 作業 2時間0分",
    ],
    [
      "取り下げのカードは「取り下げ」と作業にかかった時間",
      "done",
      {
        sign: "done",
        section: null,
        reason: null,
        stageLabel: "取り下げ",
        stageChangedAt: now - 60_000,
        workDurationMs: 60_000,
      },
      "取り下げ 作業 1分",
    ],
    [
      "作業にかかった時間を出せない終了したカードは工程の名前だけを出す",
      "done",
      {
        sign: "done",
        section: null,
        reason: null,
        stageLabel: "完了",
        stageChangedAt: now - 7_200_000,
        workDurationMs: null,
      },
      "完了",
    ],
  ])("%s", (_, column, patch, expected) => {
    expect(cardStatus(conversation(patch), column, now)).toBe(expected);
  });

  it("作業時間がまだ無い作業中のカードは、工程の名前だけを出して時間を出さない", () => {
    const value = conversation({ reason: "working", status: "", activity, workTime: null });
    expect(cardStatus(value, "reply", now)).toBe("実装 · Bash(npm test)");
    expect(implementingWell({ ...value, progress: null, tree: null }, now)).toMatchObject({
      sentence: "実装",
    });
  });

  it("（US-002）完了のカードの作業にかかった時間は、完了してからの経過時間ではなく、画面を開いているあいだに変わらない", () => {
    const done = conversation({
      sign: "done",
      section: null,
      reason: null,
      stageLabel: "完了",
      stageChangedAt: 1_000,
      workDurationMs: 2_700_000,
    });
    expect([cardStatus(done, "done", 2_000), cardStatus(done, "done", 9_000_000)]).toEqual([
      "完了 作業 45分",
      "完了 作業 45分",
    ]);
  });
});

describe("カードの開く先", () => {
  it.each<[string, Partial<InboxCard>, string]>([
    ["待ちのカードは末尾を付けずに会話を開く", { sign: "waiting" }, "/conversations/c"],
    ["作業中のカードは末尾を付けて会話を開く", { sign: "working" }, "/conversations/c?tail=1"],
    [
      "完了のカラムの終了した会話は末尾を付けずに会話を開く",
      { sign: "done", section: null, reason: null, stageLabel: "完了", stageChangedAt: now },
      "/conversations/c",
    ],
  ])("%s", (_, patch, expected) => {
    expect(cardUrl(card(patch))).toBe(expected);
  });
});

describe("（US-078）実装中のカードの状況の欄", () => {
  const later = 10 * 3_600_000;
  const implementing = (patch: Partial<InboxCard>) =>
    card({
      sign: "working",
      section: "working",
      reason: "working",
      status: "",
      activity,
      workTime,
      progress: 53.846,
      tree: { task: "レビューと修正", startedAt: later - 111 * 60_000 },
      ...patch,
    });
  const backgroundWaiting = (status = "裏の作業を待っています: サブエージェント 1 体") => ({
    reason: "background_waiting" as const,
    status,
  });

  it.each<[string, Partial<InboxCard>, ReturnType<typeof implementingWell>]>([
    [
      "作業中で進行中のタスクがあれば、文をその題名にし、補足を最後にしたことにする",
      {},
      {
        sentence: "レビューと修正",
        progress: "53.85% · 1時間51分",
        foot: "Bash(npm test)",
        footTone: "tool",
      },
    ],
    [
      "作業中で進行中のタスクが無ければ、文を工程と作業時間にする",
      { tree: { task: null, startedAt: later - 111 * 60_000 } },
      {
        sentence: "実装 11分",
        progress: "53.85% · 1時間51分",
        foot: "Bash(npm test)",
        footTone: "tool",
      },
    ],
    [
      "木が無い作業中のカードは、文を工程と作業時間にし、進捗の行を出さない",
      { progress: null, tree: null },
      {
        sentence: "実装 11分",
        progress: null,
        foot: "Bash(npm test)",
        footTone: "tool",
      },
    ],
    [
      "裏の作業を待ち、進行中のタスクがあれば、文を working と同じくその題名にする",
      { ...backgroundWaiting(), tree: { task: "レビューと修正", startedAt: later - 111 * 60_000 } },
      {
        sentence: "レビューと修正",
        progress: "53.85% · 1時間51分",
        foot: "裏の作業を待っています: サブエージェント 1 体",
        footTone: "muted",
      },
    ],
    [
      "裏の作業を待ち、進行中のタスクが無ければ、文を工程と作業時間にする",
      { ...backgroundWaiting(), tree: { task: null, startedAt: later - 111 * 60_000 } },
      {
        sentence: "実装 11分",
        progress: "53.85% · 1時間51分",
        foot: "裏の作業を待っています: サブエージェント 1 体",
        footTone: "muted",
      },
    ],
    [
      "裏の作業を待つカードで木が無ければ、文を工程と作業時間にし、進捗の行を出さない",
      { ...backgroundWaiting(), progress: null, tree: null },
      {
        sentence: "実装 11分",
        progress: null,
        foot: "裏の作業を待っています: サブエージェント 1 体",
        footTone: "muted",
      },
    ],
    [
      "裏の作業が終わったカードは、文を状況の文にし、進捗の行は出し、補足は出さない",
      {
        sign: "working",
        reason: "background_finished",
        status: "裏の作業が終わり、続きを進めています",
      },
      {
        sentence: "裏の作業が終わり、続きを進めています",
        progress: "53.85% · 1時間51分",
        foot: "",
        footTone: "muted",
      },
    ],
    [
      "木を足した時刻が分からなければ、進捗の行は割合だけにする",
      { tree: { task: "レビューと修正", startedAt: null } },
      { sentence: "レビューと修正", progress: "53.85%", foot: "Bash(npm test)", footTone: "tool" },
    ],
  ])("%s", (_, patch, expected) => {
    expect(implementingWell(implementing(patch), later)).toEqual(expected);
  });

  it("PR の段階の会話のカードは、待ちの記号なら文を、作業中の記号なら補足を PR の段階の行にする", () => {
    const prWaiting = card({
      key: "conversation:c",
      id: "c",
      title: "PR の確認",
      sign: "waiting",
      section: "working",
      reason: "pr_waiting",
      status: "状況の文は使わない",
      pullRequests: "PR #12 · CI の実行中",
    });
    expect(cardItem(prWaiting, "pr", env(later)).copy).toBe("PR の確認\nPR #12 · CI の実行中");
    const prWorking = card({
      ...prWaiting,
      sign: "working",
      reason: "working",
      workTime,
      activity: {
        ...activity,
        stage: "pr",
        stageLabel: "PR",
      },
    });
    expect(cardItem(prWorking, "pr", env(later)).copy).toBe(
      "PR の確認\nPR 11分 · Bash(npm test)\nPR #12 · CI の実行中",
    );
  });

  it("要対応のカードは、PR の段階の行を先頭に、記号の語・止まっている工程・経過を続けて補足にする", () => {
    const urgent = card({
      sign: "instruction",
      section: "instruction",
      reason: "turn_ended",
      status: "CI の失敗を直します",
      stage: "PR",
      pullRequests: "PR #12 · CI の失敗",
      lastActivityAt: later - 60_000,
    });
    expect(cardItem(urgent, "urgent", env(later)).copy).toBe(
      "予約 API の壁打ち\nCI の失敗を直します\nPR #12 · CI の失敗 指示待ち PR 1分前",
    );
  });

  it("要対応のカードは、最後の更新の時刻が 0 のとき経過の代わりに記録なしと書く", () => {
    const urgent = card({
      sign: "instruction",
      section: "instruction",
      reason: "turn_ended",
      status: "まだ指示を送っていません",
      stage: "応答",
      lastActivityAt: 0,
    });
    expect(cardItem(urgent, "urgent", env(later)).copy).toBe(
      "予約 API の壁打ち\nまだ指示を送っていません\n指示待ち 応答 記録なし",
    );
  });

  it("PR を残したまま取り下げた会話の完了のカードは、PR の段階の行と PR を残して取り下げの会話を補足にする", () => {
    const endedWithPullRequest = card({
      sign: "done",
      section: null,
      reason: null,
      stageLabel: "取り下げ",
      stageChangedAt: later - 60_000,
      workDurationMs: 60_000,
      status: "PR を残して取り下げの会話",
      pullRequests: "PR #12 · merge 待ち",
    });
    expect(cardItem(endedWithPullRequest, "done", env(later)).copy).toBe(
      "予約 API の壁打ち\n取り下げ 作業 1分\nPR #12 · merge 待ち\nPR を残して取り下げの会話",
    );
  });

  it("yy で写す文は、題名・文・進捗の行・補足を改行でつなぐ", () => {
    const item = cardItem(implementing({}), "implement", env(later));

    expect(item.copy).toBe("予約 API の壁打ち\nレビューと修正\n53.85% · 1時間51分\nBash(npm test)");
  });
});

describe("設計完了のカード", () => {
  it("（US-093）設計完了の会話は完了のカラムで「設計完了」と作業にかかった時間を出す", () => {
    expect(
      cardStatus(
        card({
          sign: "done",
          section: null,
          reason: null,
          stageLabel: "設計完了",
          stageChangedAt: 2_400_000,
          workDurationMs: 1_200_000,
        }),
        "done",
        3_600_000,
      ),
    ).toBe("設計完了 作業 20分");
  });
});

describe("ペンディングのカラムと手動で設定したステータスのカード", () => {
  const manual = (patch: Partial<InboxCard> = {}) =>
    card({
      sign: "waiting",
      section: null,
      reason: null,
      status: "",
      stage: null,
      ...patch,
    });
  it("ペンディングのカラムのセクションが無いカードは、状況に「ペンディング」を出し、補足に経過を右に寄せて出す", () => {
    const pending = manual({
      stageLabel: "ペンディング",
      stageChangedAt: now - 660_000,
    });
    expect(cardStatus(pending, "pending", now)).toBe("ペンディング");
    expect(cardItem(pending, "pending", env()).copy).toBe(
      "予約 API の壁打ち\nペンディング\n11分前",
    );
  });
  it("ペンディングのカラムのカードは、数える PR があれば PR の段階の行を経過の左に並べる", () => {
    const pending = manual({
      stageLabel: "ペンディング",
      stageChangedAt: now - 660_000,
      pullRequests: "PR #12 · CI の実行中",
    });
    expect(cardItem(pending, "pending", env()).copy).toBe(
      "予約 API の壁打ち\nペンディング\nPR #12 · CI の実行中 11分前",
    );
  });
  it("ペンディングのカラムの作業中のカードは、状況に工程と作業時間と最後にしたことを出し、補足に経過を出さない", () => {
    const pending = manual({
      sign: "working",
      section: "working",
      reason: "working",
      workTime,
      activity: {
        ...activity,
        stage: "pending",
        stageLabel: "ペンディング",
      },
    });
    expect(cardStatus(pending, "pending", now)).toBe("ペンディング 11分 · Bash(npm test)");
    expect(cardItem(pending, "pending", env()).copy).toBe(
      "予約 API の壁打ち\nペンディング 11分 · Bash(npm test)",
    );
  });
  it("ペンディングのカラムの作業中のカードは、数える PR があれば PR の段階の行だけを補足に出す", () => {
    const pending = manual({
      sign: "working",
      section: "working",
      reason: "working",
      workTime,
      activity: {
        ...activity,
        stage: "pending",
        stageLabel: "ペンディング",
      },
      pullRequests: "PR #12 · CI の実行中",
    });
    expect(cardItem(pending, "pending", env()).copy).toBe(
      "予約 API の壁打ち\nペンディング 11分 · Bash(npm test)\nPR #12 · CI の実行中",
    );
  });
  it.each<[string, ColumnName, string, string]>([
    ["応答のカード", "reply", "応答", "応答 11分"],
    ["設計のカード", "design", "設計レビュー", "設計レビュー 11分"],
  ])(
    "セクションが無い手動で設定したステータスの%sは、状況に工程と作業時間を出し、PR があれば補足に出す",
    (_case, column, stageLabel, expected) => {
      const value = manual({
        stageLabel,
        workTime,
        pullRequests: "PR #12 · CI の実行中",
      });
      expect(cardStatus(value, column, now)).toBe(expected);
      expect(cardItem(value, column, env()).copy).toBe(
        `予約 API の壁打ち\n${expected}\nPR #12 · CI の実行中`,
      );
    },
  );
  it("実装のカラムのセクションが無い手動で設定したステータスのカードは、状況に工程と作業時間を出す", () => {
    const value = manual({ stageLabel: "実装", workTime });
    expect(cardStatus(value, "implement", now)).toBe("実装 11分");
  });
  it("（US-002）マージ承認のカードの状況の欄に、工程「マージ承認」と作業時間が表示される", () => {
    const value = manual({ stageLabel: "マージ承認", workTime });
    expect(cardStatus(value, "merge", now)).toBe("マージ承認 11分");
    expect(cardItem(value, "merge", env()).copy).toBe("予約 API の壁打ち\nマージ承認 11分");
  });
  it("（US-093）マージ中のカードは状況に「マージ中 <経過>」と段階の文を出し、失敗したカードは「マージ承認 <作業時間>」と「マージに失敗しました」を出す", () => {
    const merging = manual({
      sign: "working",
      stageLabel: "完了",
      workTime,
      merge: { state: "merging", startedAt: now - 12_000, phase: "pushing", issue: null },
    });
    expect(cardStatus(merging, "merge", now)).toBe("マージ中 12秒");
    expect(cardItem(merging, "merge", env()).copy).toBe(
      "予約 API の壁打ち\nマージ中 12秒\norigin へ push しています",
    );
    const closing = manual({
      sign: "working",
      stageLabel: "完了",
      workTime,
      merge: {
        state: "merging",
        startedAt: now - 65_000,
        phase: "closing_issues",
        issue: 519,
      },
    });
    expect(cardItem(closing, "merge", env()).copy).toBe(
      "予約 API の壁打ち\nマージ中 1分5秒\nissue #519 を閉じています",
    );
    const failed = manual({
      sign: "waiting",
      stageLabel: "マージ承認",
      workTime,
      merge: { state: "failed", error: "マージできませんでした。理由" },
    });
    expect(cardStatus(failed, "merge", now)).toBe("マージ承認 11分");
    expect(cardItem(failed, "merge", env()).copy).toBe(
      "予約 API の壁打ち\nマージ承認 11分\nマージに失敗しました",
    );
  });
  it("（US-093）マージ待ちのカードは「マージ待ち (<位置>番目)」を出し、PR を作成中のカードは「PR を作っています…」を出す", () => {
    const queued = manual({
      sign: "waiting",
      stageLabel: "マージ承認",
      workTime,
      merge: { state: "queued", position: 2 },
    });
    expect(cardStatus(queued, "merge", now)).toBe("マージ待ち (2番目)");
    expect(cardItem(queued, "merge", env()).copy).toBe("予約 API の壁打ち\nマージ待ち (2番目)");
    const creating = manual({
      sign: "waiting",
      stageLabel: "マージ承認",
      workTime,
      prMerge: { state: "creating", number: null, reason: null, cause: null },
    });
    expect(cardStatus(creating, "merge", now)).toBe("PR を作っています…");
    expect(cardItem(creating, "merge", env()).copy).toBe("予約 API の壁打ち\nPR を作っています…");
  });
  it("ランナーとつながっていないあいだは、作業時間に増えている区間を足さない", () => {
    const value = manual({
      sign: "working",
      section: "working",
      reason: "working",
      workTime: { workTimeMs: 60_000, growingSince: now - 660_000 },
      activity,
    });
    expect(cardStatus(value, "reply", now, true)).toBe("実装 12分 · Bash(npm test)");
    expect(cardStatus(value, "reply", now, false)).toBe("実装 1分 · Bash(npm test)");
  });
  it("手動で設定したステータスが完了のカードは、完了の作業にかかった時間と PR の段階の行を出す", () => {
    const value = manual({
      sign: "done",
      workDurationMs: 60_000,
      stageLabel: "完了",
      stageChangedAt: now - 60_000,
      pullRequests: "PR #12 · CI の実行中",
    });
    expect(cardStatus(value, "done", now)).toBe("完了 作業 1分");
    expect(cardItem(value, "done", env()).copy).toBe(
      "予約 API の壁打ち\n完了 作業 1分\nPR #12 · CI の実行中",
    );
  });
});

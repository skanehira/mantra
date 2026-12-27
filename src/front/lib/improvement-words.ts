import type {
  DiffFile,
  Improvement,
  ImprovementComment,
  ImprovementFailure,
  ImprovementItemState,
  ImprovementItemView,
  ImprovementQuote,
  LineRange,
  ProposalEvent,
  RoundEvent,
  RoundKindName,
  RoundProgressStep,
  RoundStepName,
  RoundStepState,
} from "../../shared/api/improvements";
import type { Lesson } from "../../shared/api/lessons";
export { legacyAgentNames as agentName } from "../../shared/agent";

export type Tone = "wait-strong" | "doing-strong" | "doing" | "done" | "muted";

const strengthNames: Record<Lesson["strength"], string> = {
  none: "まだ無い",
  text: "規約の文",
  review: "レビューの観点",
  check: "機械の検査",
};

export function targetWords(
  improvement: Pick<Improvement, "source" | "target" | "project" | "repository">,
) {
  if (improvement.source === "criteria")
    return {
      full: "改善案を作る基準",
      short: "改善案を作る基準",
      where: "このアプリの docs/improvement-criteria.md",
      note: "このアプリの docs/improvement-criteria.md",
    };
  switch (improvement.target) {
    case "harness":
      return {
        full: "AI の開発手順",
        short: "AI の開発手順",
        where: "このアプリの harness/",
        note: "このアプリの harness/",
      };
    case "personal":
      return {
        full: "あなたの共通の指示",
        short: improvement.repository,
        where: improvement.repository,
        note: improvement.repository,
      };
    case "project":
      return {
        full: `プロジェクト ${improvement.project?.name ?? ""} の設計書・規約`,
        short: `${improvement.project?.name ?? ""} の設計書・規約`,
        where: improvement.repository,
        note: improvement.repository,
      };
    default:
      return {
        full: "改善案を作る基準",
        short: "改善案を作る基準",
        where: improvement.repository,
        note: "このアプリの docs/improvement-criteria.md",
      };
  }
}

export function kindWords(
  kind: Improvement["lessons"][number]["improvementKind"],
  lesson: Pick<Lesson, "ruleStatus" | "strength"> | null,
) {
  switch (kind) {
    case "add":
      return lesson?.ruleStatus === "wrong"
        ? { name: "規約を直す", description: "規約が誤っていたので、書き直すか消します" }
        : { name: "規約を足す", description: "規約が無かったので、新しく書き足します" };
    case "enforce":
      return {
        name: "規約を守られる形にする",
        description:
          "規約はあったのに守られなかったので、レビューの観点か機械の検査に移すか、短くして目立たせます",
      };
    case "strengthen":
      return {
        name: "一段強くする",
        description: `反映した後にも同じことが起きたので、いまの形 (${strengthNames[lesson?.strength ?? "none"]}) より強い形にします`,
      };
    case "praise":
      return {
        name: "認められた進め方を書く",
        description: "開発者が認めた進め方を規約に書きます",
      };
  }
}

export const ruleStatusText: Record<Lesson["ruleStatus"], string> = {
  absent: "規約が無かった",
  not_followed: "規約はあったが、守られなかった",
  wrong: "規約が誤っていた",
  none: "",
};
export const directionText: Record<Lesson["direction"], string> = {
  short: "すべきことをしなかった (足りなかった)",
  excess: "しなくてよいことをした (やりすぎだった)",
  none: "",
};

export function fileChange(file: DiffFile) {
  const lines = file.hunks.flatMap((hunk) => hunk.lines);
  const added = lines.filter((line) => line.kind === "add").length;
  const removed = lines.filter((line) => line.kind === "del").length;
  const status =
    file.status === "added" ? "新しいファイル" : file.status === "deleted" ? "削除" : "変更";
  return [status, added ? `追加 ${added} 行` : "", removed ? `削除 ${removed} 行` : ""]
    .filter(Boolean)
    .join("、");
}

export function rangeText(range: LineRange | null | undefined) {
  if (!range || (range.start === 0 && range.end === 0)) return "";
  return range.start === range.end ? `行 ${range.start}` : `行 ${range.start}〜${range.end}`;
}

export function itemStateWords(state: ImprovementItemState): { text: string; tone: Tone } {
  switch (state) {
    case "open":
      return { text: "レビュー待ち", tone: "muted" };
    case "adopted":
      return { text: "採用済み", tone: "done" };
    case "applying":
      return { text: "反映しています", tone: "doing-strong" };
    case "rejected":
      return { text: "却下しました", tone: "muted" };
    case "applied":
      return { text: "反映しました", tone: "done" };
  }
}

export function canOperateItem(item: Pick<ImprovementItemView, "state" | "replying">) {
  return (item.state === "open" || item.state === "adopted") && !item.replying;
}

export function adoptLabel(item: Pick<ImprovementItemView, "state">) {
  return item.state === "adopted" ? "採用を取り消す" : "採用する";
}

export function commentAuthor(author: ImprovementComment["author"]) {
  return author === "developer" ? "あなた" : "AI";
}

export function quoteHeading(quote: ImprovementQuote) {
  if (quote.source === "background") return "変更の背景を引用";
  return quote.start === quote.end
    ? `行 ${quote.start} を引用`
    : `行 ${quote.start}〜${quote.end} を引用`;
}

export function commentLineWords(item: Pick<ImprovementItemView, "comments" | "replying">) {
  const state = item.replying
    ? { text: "AI が返信しています…", tone: "doing" as const }
    : item.comments.some((comment) => comment.author === "ai")
      ? { text: "AI が返信しました", tone: "muted" as const }
      : null;
  return { count: `コメント ${item.comments.length} 件`, state };
}

export function threadEmptyMessage() {
  return "まだコメントはありません。変更の行を選んで Space q 質問 / Space c 指示 を押すか、i でコメントを書くと、AI が返信します";
}

export const backgroundModalTitle = "変更の背景";
export const fileLoadingText = "ファイル全体を読み込んでいます…";
export const fileFailedText = "ファイル全体を読み込めませんでした";
export const fileBinaryText = "バイナリのためファイル全体を出しません";
export const fileTooLargeText = "ファイルが大きいため、ファイル全体は出しません";
export const diffBinaryText = "バイナリのため差分を出しません";

export function fileViewNote(lineCount: number, deleted: boolean) {
  return deleted
    ? `ファイル全体 · ${lineCount} 行 (変更前のファイル)`
    : `ファイル全体 · ${lineCount} 行 (変更後のファイル。削除した行は元の位置に差し込む)`;
}

export const menuDescriptions = {
  viewFile: "変更後のファイル全体をこの場所に出す",
  backToDiff: "差分の表示に戻す",
  adopt: "この変更を採用する",
  unadopt: "この変更の採用を取り消す",
  reject: "理由を書いてこの変更を却下する",
  apply: "採用した変更をまとめて反映する",
  round: "拾う会話の件数から回を始める",
  progress: "改善案の進捗の画面を開く",
  retry: "作れなかった改善案をやり直す",
  retryApply: "同じ採用済みの変更でもう一度反映する",
  toggleChat: "失敗の原因と直し方を AI と相談する",
  close: "この表示を閉じる",
} as const;

export function failureText(failure: ImprovementFailure) {
  const range = rangeText(failure.range);
  const place = [failure.repository, failure.path].filter(Boolean).join(" の ");
  return [failure.reason, place, range].filter(Boolean).join(" — ");
}

export function improvementFileCount(items: readonly Pick<ImprovementItemView, "path">[]) {
  return new Set(items.map((item) => item.path)).size;
}

export function emptyMessage() {
  return "閉じた会話から教訓を拾い、同じ教訓が別々の会話で 2 回見つかると、改善案になります。04:00 を待たずに作るときは「今すぐまとめる」を押します。";
}

export function roundKindText(kind: RoundKindName): string {
  switch (kind) {
    case "daily":
      return "毎日の回";
    case "urgent":
      return "急ぎの回";
    case "manual":
      return "手動の回";
    case "retry":
      return "やり直しの回";
  }
}

export function roundStepName(step: RoundStepName): string {
  switch (step) {
    case "pick":
      return "会話から教訓を拾う";
    case "summarize":
      return "教訓をまとめる";
    case "propose":
      return "改善案を作る";
  }
}

export function roundStepStateWords(state: RoundStepState): {
  text: string;
  tone: "muted" | "doing-strong" | "wait";
} {
  switch (state) {
    case "done":
      return { text: "完了", tone: "muted" };
    case "doing":
      return { text: "進行中", tone: "doing-strong" };
    case "interrupted":
      return { text: "中断", tone: "wait" };
    case "pending":
      return { text: "未着手", tone: "muted" };
    case "skipped":
      return { text: "行わない", tone: "muted" };
  }
}

export function roundStepCountText(
  step: Pick<RoundProgressStep, "state" | "done" | "total">,
): string {
  return step.state === "done" || step.state === "doing" || step.state === "interrupted"
    ? `${step.done} / ${step.total} 件`
    : "";
}

function conversationTitle(title: string | null): string {
  return title ? title : "(題名なし)";
}

export function roundEventWords(event: RoundEvent): { text: string; wait: boolean } {
  switch (event.kind) {
    case "picked":
      return event.candidates === 0
        ? {
            text: `会話「${conversationTitle(event.title)}」から教訓は見つかりませんでした`,
            wait: false,
          }
        : {
            text: `会話「${conversationTitle(event.title)}」から教訓を ${event.candidates} 件拾いました`,
            wait: false,
          };
    case "pick_failed":
      return {
        text: `会話「${conversationTitle(event.title)}」の教訓を拾えませんでした: ${event.reason}`,
        wait: true,
      };
    case "summarized":
      return {
        text: `教訓の候補 ${event.candidates} 件を ${event.lessons} 件の教訓にまとめました`,
        wait: false,
      };
    case "summarize_failed":
      return {
        text: `教訓の候補 ${event.candidates} 件をまとめられませんでした: ${event.reason}`,
        wait: true,
      };
    case "proposal_created":
      return {
        text: `教訓 ${event.lessons} 件から改善案「${event.title}」を作りました`,
        wait: false,
      };
    case "proposal_attached":
      return {
        text: `既存の改善案「${event.title}」に教訓 ${event.lessons} 件を足しました`,
        wait: false,
      };
    case "lesson_skipped":
      return { text: `教訓「${event.statement}」を除外しました: ${event.reason}`, wait: false };
    case "proposal_failed": {
      if (event.lesson === null)
        return { text: `改善案を作れませんでした: ${event.reason}`, wait: true };
      const others = (event.lessons ?? 1) - 1;
      return {
        text:
          others > 0
            ? `教訓「${event.lesson}」ほか ${others} 件から改善案を作れませんでした: ${event.reason}`
            : `教訓「${event.lesson}」から改善案を作れませんでした: ${event.reason}`,
        wait: true,
      };
    }
    case "criteria_changed":
      return {
        text: `改善案を作る基準を見直して、改善案「${event.title}」を作りました`,
        wait: false,
      };
    case "criteria_unchanged":
      return { text: "改善案を作る基準を見直しました。変える点はありませんでした", wait: false };
    case "criteria_failed":
      return { text: `改善案を作る基準を見直せませんでした: ${event.reason}`, wait: true };
  }
}

export type ProposalEventWords = {
  text: string;
  tone: "done" | "wait" | null;
  where: string | null;
  detail: string | null;
  failures: string[];
};

export function proposalEventWords(event: ProposalEvent): ProposalEventWords {
  const name = `改善案「${event.improvement.title}」`;
  const e = event.event;
  const plain = (text: string): ProposalEventWords => ({
    text,
    tone: null,
    where: null,
    detail: null,
    failures: [],
  });
  switch (e.kind) {
    case "created":
      return {
        text: `${name}ができました`,
        tone: null,
        where: targetWords(event.improvement).full,
        detail: null,
        failures: [],
      };
    case "lessons_added":
      return plain(`${name}に教訓を ${e.lessons} 件足しました`);
    case "item_adopted":
      return plain(`${name}の「${e.path}」を採用しました`);
    case "item_unadopted":
      return plain(`${name}の「${e.path}」の採用を取り消しました`);
    case "item_rejected":
      return {
        text: `${name}の「${e.path}」を却下しました`,
        tone: null,
        where: null,
        detail: `理由: ${e.reason}`,
        failures: [],
      };
    case "apply_started":
      return plain(`${name}の変更 ${e.count} 件を反映しています`);
    case "apply_succeeded":
      return { ...plain(`${name}の変更 ${e.count} 件を反映しました`), tone: "done" };
    case "apply_failed":
      return {
        text: `${name}の反映に失敗しました`,
        tone: "wait",
        where: null,
        detail: null,
        failures: e.failures.map(failureText),
      };
    case "conflict_resolved":
      return {
        ...plain(`${name}の「${e.path}」のコンフリクトを自動で直して提案しなおしました`),
        tone: "wait",
      };
    case "diff_fixed":
      return plain(`${name}の「${e.path}」の差分を AI が直して提案しなおしました`);
  }
}

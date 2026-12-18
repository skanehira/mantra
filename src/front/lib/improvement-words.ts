import type {
  DiffFile,
  Improvement,
  ImprovementComment,
  ImprovementFailure,
  ImprovementItemState,
  ImprovementItemView,
  LineRange,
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
        where: `ハーネス: ${improvement.repository}`,
        note: `ハーネス: ${improvement.repository}`,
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

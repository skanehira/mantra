import type {
  DiffFile,
  Improvement,
  ImprovementComment,
  ImprovementFailure,
  ImprovementItemView,
  ImprovementQuote,
  ImprovementState,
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
        full: "このアプリ",
        short: "このアプリ",
        where: improvement.repository,
        note: "このアプリのリポジトリ",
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

export function improvementStateWords(state: ImprovementState): { text: string; tone: Tone } {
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

export function canAdoptOrReject(
  improvement: Pick<Improvement, "state"> & {
    items: readonly Pick<ImprovementItemView, "replying">[];
  },
): boolean {
  return (
    (improvement.state === "open" || improvement.state === "adopted") &&
    !improvement.items.some((item) => item.replying)
  );
}

export function canComment(
  improvement: Pick<Improvement, "state">,
  item: Pick<ImprovementItemView, "replying">,
): boolean {
  return (improvement.state === "open" || improvement.state === "adopted") && !item.replying;
}

export function adoptLabel(improvement: Pick<Improvement, "state">) {
  return improvement.state === "adopted" ? "採用を取り消す" : "採用する";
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

export const fileLoadingText = "ファイル全体を読み込んでいます…";
export const fileFailedText = "ファイル全体を読み込めませんでした";
export const fileBinaryText = "バイナリのためファイル全体を出しません";
export const fileTooLargeText = "ファイルが大きいため、ファイル全体は出しません";
export const diffBinaryText = "バイナリのため差分を出しません";

export function fileViewNote(lineCount: number, deleted: boolean) {
  if (lineCount === 0) return "ファイル全体 · 0 行";
  return deleted
    ? `ファイル全体 · ${lineCount} 行 (変更前のファイル)`
    : `ファイル全体 · ${lineCount} 行 (変更後のファイル。削除した行は元の位置に差し込む)`;
}

export const inputLabels = {
  comment: "コメント",
  rejectReason: "却下の理由 (必須)",
  failureChat: "失敗を AI と直す",
  pickLimit: "拾う会話の件数",
} as const;

export const inputPlaceholders = {
  comment: "コメントを書く",
  rejectReason: "却下の理由 (必須)",
  failureChat: "失敗の原因や直し方を AI に書く",
  pickLimit: "空なら全部",
  pickLimitStopped: "件数 (必須)",
} as const;

export const commentEmptyText = "まだコメントはありません。コメントを書くと、AI が返信します";
export const commentEmptyHint = "コメントを書くと送れる";
export const rejectEmptyHint = "理由を書くと却下できる";
export const conflictResolvedTitle = "コンフリクトを自動で直して提案しなおしました";
export const conflictResolvedDescription =
  "最新の内容に合わせて差分を直しました。ぶつかった箇所を含めた差分と、直した理由を変更背景に書いています。読んでから改善案を採用するか却下するかを選んでください";

export function failureText(failure: ImprovementFailure) {
  const range = rangeText(failure.range);
  const place = [failure.repository, failure.path].filter(Boolean).join(" の ");
  return [failure.reason, place, range].filter(Boolean).join(" — ");
}

export function improvementFileCount(items: readonly Pick<ImprovementItemView, "path">[]) {
  return new Set(items.map((item) => item.path)).size;
}

export function emptyMessage() {
  return "完了した会話から教訓を拾い、同じ教訓が別々の会話で 2 回見つかると、改善案になります。04:00 を待たずに作るときは「今すぐまとめる」を押します。";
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
    case "adopted":
      return plain(`${name}を採用しました`);
    case "unadopted":
      return plain(`${name}の採用を取り消しました`);
    case "rejected":
      return {
        text: `${name}を却下しました`,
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

export type BackgroundGroup = {
  statement: string;
  lines: { label: string | null; value: string }[];
};

function splitLabel(value: string): { label: string | null; value: string } {
  const at = value.indexOf(": ");
  if (at < 0) return { label: null, value };
  return { label: value.slice(0, at), value: value.slice(at + 2) };
}

export function parseBackground(why: string): BackgroundGroup[] {
  const groups: BackgroundGroup[] = [];
  for (const line of why.split("\n")) {
    if (line.trim() === "") continue;
    if (line.startsWith("- **")) {
      const end = line.indexOf("**", 4);
      const statement = end >= 0 ? line.slice(4, end) : line.slice(4);
      groups.push({ statement, lines: [] });
      continue;
    }
    if (line.startsWith("  ") && groups.length > 0) {
      groups.at(-1)!.lines.push(splitLabel(line.trim()));
      continue;
    }
    if (line.startsWith("- ")) {
      const rest = line.slice(2);
      const at = rest.indexOf(": ");
      if (at >= 0)
        groups.push({
          statement: rest.slice(0, at),
          lines: [{ label: null, value: rest.slice(at + 2) }],
        });
      else groups.push({ statement: rest, lines: [] });
      continue;
    }
    const split = splitLabel(line);
    groups.push({
      statement: split.label ?? split.value,
      lines: split.label ? [{ label: null, value: split.value }] : [],
    });
  }
  return groups;
}

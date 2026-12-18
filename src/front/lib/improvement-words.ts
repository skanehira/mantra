import type {
  DiffFile,
  ImprovementDetail,
  ImprovementItem,
  ImprovementKind,
  ImprovementState,
  RejectCategory,
} from "../../shared/api/improvements";
import type { Lesson } from "../../shared/api/lessons";

export type Tone = "wait-strong" | "doing-strong" | "doing" | "done" | "muted";
export type LocalOutcome = "applied" | "rejected" | "regenerating" | "regenerated";

const applyFailurePrefix = "反映できませんでした: ";
const regenerateFailurePrefix = "作り直せませんでした: ";

export function targetNames(
  target: ImprovementItem["target"],
  project: ImprovementItem["project"],
  repository?: string | null,
) {
  const full =
    target === "harness"
      ? "AI の開発手順"
      : target === "personal"
        ? "あなたの共通の指示"
        : `プロジェクト ${project?.name ?? ""} の設計書・規約`;
  const short = target === "project" ? `${project?.name ?? ""} の設計書・規約` : full;
  const where =
    repository === undefined || repository === null
      ? ""
      : target === "harness"
        ? `ハーネス: ${repository}`
        : repository;
  return { full, short, where };
}

export const rejectCategoryNames: Record<RejectCategory, string> = {
  duplicate: "ほかの案と重複",
  project_specific: "特定のプロジェクトだけの話",
  rule_exists: "同じ規則がもうある",
};

export const rejectInput = {
  target: "書いた理由は改善案に残り、AI が教訓の拾い方と改善案の作り方を直すのに使う",
  allowEmpty: false,
};

const strengthNames: Record<Lesson["strength"], string> = {
  none: "未反映",
  text: "規約の文",
  review: "レビューの観点",
  check: "機械の検査",
};

export function kindWords(
  kind: ImprovementKind,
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
        description: "開発者が認めた進め方を、規約に書きます",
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
export { legacyAgentNames as agentName } from "../../shared/agent";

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

const stripped = (error: string, prefix: string) => error.slice(prefix.length);

export function cardStatus(
  item: ImprovementItem,
  local?: LocalOutcome,
): { text: string; tone: Tone } {
  if (local === "applied") return { text: "反映しました", tone: "done" };
  if (local === "rejected") return { text: "却下しました", tone: "muted" };
  if (local === "regenerating") return { text: "作り直しています", tone: "doing" };
  if (local === "regenerated") return { text: "作り直しました", tone: "muted" };
  if (item.state === "failed" && item.error)
    return {
      text: `反映に失敗しました: ${stripped(item.error, applyFailurePrefix)}`,
      tone: "wait-strong",
    };
  if (item.state === "open" && item.error?.startsWith(regenerateFailurePrefix))
    return {
      text: `作り直しに失敗しました: ${stripped(item.error, regenerateFailurePrefix)}`,
      tone: "wait-strong",
    };
  const states: Record<ImprovementState, { text: string; tone: Tone }> = {
    open: { text: "レビュー待ち", tone: "muted" },
    failed: { text: "反映に失敗しました", tone: "wait-strong" },
    applying: { text: "反映しています", tone: "doing-strong" },
    applied: { text: "反映しました", tone: "done" },
    rejected: { text: "却下しました", tone: "muted" },
    superseded: { text: "作り直しました", tone: "muted" },
  };
  return states[item.state];
}

export function headline(
  detail: ImprovementDetail,
  regenerating: boolean,
): { text: string; tone: Tone; operations: boolean } {
  if (regenerating && detail.state === "open")
    return { text: "作り直しています。できると一覧に出ます", tone: "doing", operations: false };
  switch (detail.state) {
    case "open":
      return {
        text: "レビュー待ちです。読んで、反映・却下・作り直しのどれかを選んでください",
        tone: "muted",
        operations: true,
      };
    case "applying":
      return {
        text: `反映しています: ${detail.repository} の ${detail.defaultBranch} へ commit・push しています`,
        tone: "doing-strong",
        operations: false,
      };
    case "failed":
      return {
        text: "反映に失敗しました。理由は「気を付ける点」にあります。反映し直すか、作り直すか、却下してください",
        tone: "wait-strong",
        operations: true,
      };
    case "applied":
      return {
        text: `反映しました (コミット ${(detail.appliedCommit ?? detail.headCommit ?? "").slice(0, 7)})`,
        tone: "muted",
        operations: false,
      };
    case "rejected":
      return {
        text:
          detail.rejectedBy === "ai" && detail.rejectCategory
            ? `AI が除外しました (${rejectCategoryNames[detail.rejectCategory]}): ${detail.rejectReason ?? ""}`
            : "却下しました。この教訓は、別々の会話の根拠が 2 件そろうまで改善案になりません",
        tone: "muted",
        operations: false,
      };
    case "superseded":
      return {
        text: "作り直しました。新しい改善案は一覧にあります",
        tone: "muted",
        operations: false,
      };
  }
}

export function cautions(
  detail: ImprovementDetail,
): { title: string; text: string; extra?: string }[] {
  const items: { title: string; text: string; extra?: string }[] = [];
  const error = detail.error ?? "";
  if (error.startsWith(applyFailurePrefix))
    items.push({ title: "反映に失敗しました", text: stripped(error, applyFailurePrefix) });
  if (error.startsWith(regenerateFailurePrefix))
    items.push({ title: "作り直しに失敗しました", text: stripped(error, regenerateFailurePrefix) });
  if (detail.state === "applied" && error)
    items.push({ title: "手元の clone が古いままです", text: error });
  if (detail.loosensVerification)
    items.push({
      title: "検証を緩める変更を含みます",
      text: "レビューの観点か機械の検査を、消すか弱める変更です。差分で消える行を確かめてください。",
      extra: `AI が示した根拠: ${detail.justification ?? ""}`,
    });
  return items;
}

export function confirmText(
  detail: Pick<ImprovementDetail, "repository" | "defaultBranch" | "title">,
) {
  return `${detail.repository} の ${detail.defaultBranch} ブランチへ「${detail.title}」を commit・push しますか? 取り消せません。`;
}

export function operationNote(detail: Pick<ImprovementDetail, "repository" | "defaultBranch">) {
  return `反映すると、${detail.repository} の ${detail.defaultBranch} ブランチへ直接 commit・push します。PR は作りません。`;
}

function countBy(keys: readonly string[]) {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return [...counts];
}

export function batchWords(
  items: readonly Pick<
    ImprovementItem,
    "kind" | "target" | "project" | "repository" | "defaultBranch" | "loosensVerification"
  >[],
) {
  const n = items.length;
  const loosens = items.filter((item) => item.loosensVerification).length;
  return {
    heading: `${n} 件をチェックしています`,
    targets: countBy(items.map((item) => targetNames(item.target, item.project).short))
      .map(([name, count]) => `${name} ${count} 件`)
      .join("、"),
    apply: `チェックした ${n} 件を反映する`,
    question: `チェックした ${n} 件を commit・push しますか? 取り消せません。`,
    repositories: countBy(items.map((item) => `${item.repository} の ${item.defaultBranch}`)).map(
      ([place, count]) => `${place} ブランチへ ${count} 件`,
    ),
    loosens: loosens > 0 ? `検証を緩める変更を含む案が ${loosens} 件あります` : null,
  };
}

import {
  optionalRejectReason,
  type ImprovementDetail,
  type ImprovementItem,
  type ImprovementKind,
  type ImprovementStage,
  type ImprovementState,
  type IssueDraftKind,
  type Judgment,
  type RejectCategory,
} from "../../shared/api/improvements";
import type { DesignFile } from "../../shared/api/design";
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
        : target === "sukuna"
          ? "sukuna 自身"
          : `プロジェクト ${project?.name ?? ""} の設計書・規約`;
  const short = target === "project" ? `${project?.name ?? ""} の設計書・規約` : full;
  const where =
    repository === undefined || repository === null
      ? ""
      : target === "harness"
        ? `ハーネス: ${repository}`
        : target === "sukuna"
          ? `${repository} に issue を作る`
          : repository;
  return { full, short, where };
}

export const stageNames: Record<ImprovementStage, string> = {
  extract: "教訓を拾う",
  consolidate: "教訓をまとめる",
  propose: "改善案を作る",
};
export const rejectCategoryNames: Record<RejectCategory, string> = {
  duplicate: "ほかの案と重複",
  project_specific: "特定のプロジェクトだけの話",
  rule_exists: "同じ規則がもうある",
  sukuna_cause: "原因は sukuna にある",
};
export const issueKindNames: Record<IssueDraftKind, string> = {
  bug: "不具合を直す",
  enhancement: "機能を足す・変える",
  refactoring: "作りを見直す",
};

export function judgmentLabel(judgment: Pick<Judgment, "kind" | "category">) {
  if (judgment.kind === "regenerated") return "作り直し";
  if (judgment.kind === "excluded" && judgment.category)
    return `AI: ${rejectCategoryNames[judgment.category]}`;
  return "却下";
}

export function rejectInput(kind: ImprovementKind) {
  return optionalRejectReason(kind)
    ? { target: "書かなくても却下できる。書いた理由は改善案に残る", allowEmpty: true }
    : {
        target: "書いた理由は改善案に残り、AI が教訓の拾い方と改善案の作り方を直すのに使う",
        allowEmpty: false,
      };
}

const issueDraftOf = (detail: Pick<ImprovementDetail, "issueDraft">) => detail.issueDraft !== null;

const strengthNames: Record<Lesson["strength"], string> = {
  none: "未反映",
  text: "規約の文",
  review: "レビューの観点",
  check: "機械の検査",
};

export function kindWords(
  kind: ImprovementItem["kind"],
  lesson: Pick<Lesson, "ruleStatus" | "strength"> | null,
  shown: { target: ImprovementItem["target"]; stage: ImprovementStage | null } = {
    target: "harness",
    stage: null,
  },
) {
  if (kind === "criteria") {
    const stage = stageNames[shown.stage ?? "propose"];
    return {
      name: `「${stage}」の基準を直す`,
      description: `開発者の却下と作り直し、AI の除外から、「${stage}」のずれをまとめました。反映すると、基準を直す sukuna の issue ができます`,
    };
  }
  if (shown.target === "sukuna")
    return kind === "strengthen"
      ? {
          name: "sukuna をもう一度直す",
          description:
            "前の issue で直した後にも同じことが起きたので、直し方を見直す issue の下書きを作ります",
        }
      : {
          name: "sukuna の issue を作る",
          description:
            "原因が sukuna の指示か動きにあるので、直す issue の下書きを作ります。反映すると issue ができ、精査から自動で進みます",
        };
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
    case "revert":
      return {
        name: "反映を戻す",
        description: "反映した後に自動フローの指標が悪くなったので、その反映を元に戻します",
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
export const providerName = { claude: "Claude Code", codex: "Codex" } as const;

export function fileChange(file: DesignFile) {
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
  if (item.revertError) return { text: "戻す案を作れませんでした", tone: "wait-strong" };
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
        text: detail.createdIssue
          ? `issue #${detail.createdIssue.number} を作りました。精査から自動で進みます`
          : `反映しました (コミット ${(detail.appliedCommit ?? detail.headCommit ?? "").slice(0, 7)})`,
        tone: "muted",
        operations: false,
      };
    case "rejected":
      return {
        text:
          detail.rejectedBy === "ai" && detail.rejectCategory
            ? `AI が除外しました (${rejectCategoryNames[detail.rejectCategory]}): ${detail.rejectReason ?? ""}`
            : detail.kind === "revert"
              ? "却下しました。反映した改善はそのまま残ります"
              : detail.kind === "criteria"
                ? "却下しました。使った判断の記録は次の案に使いません"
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
  if (detail.revertError)
    items.push({
      title: "戻す案を作れませんでした",
      text: `指標が悪くなりましたが、戻す改善案を作れませんでした: ${detail.revertError}。次の回でもう一度作ります`,
    });
  if (detail.kind === "revert")
    items.push({
      title: "反映を戻す案です",
      text: `「${detail.reverts?.title ?? ""}」の反映を戻します。反映の後に、次の指標が悪くなりました。`,
      extra: detail.body,
    });
  if (detail.loosensVerification)
    items.push({
      title: "検証を緩める変更を含みます",
      text: "レビューの観点か機械の検査を、消すか弱める変更です。差分で消える行を確かめてください。",
      extra: `AI が示した根拠: ${detail.justification ?? ""}`,
    });
  return items;
}

export function confirmText(
  detail: Pick<ImprovementDetail, "repository" | "defaultBranch" | "title" | "issueDraft">,
) {
  return issueDraftOf(detail)
    ? `${detail.repository ?? ""} に issue「${detail.title}」を作りますか? issue は精査待ちで作ります。`
    : `${detail.repository} の ${detail.defaultBranch} ブランチへ「${detail.title}」を commit・push しますか? 取り消せません。`;
}

export function operationNote(
  detail: Pick<ImprovementDetail, "repository" | "defaultBranch" | "issueDraft">,
) {
  return issueDraftOf(detail)
    ? `反映すると、${detail.repository ?? ""} に精査待ちの issue を作ります。`
    : `反映すると、${detail.repository} の ${detail.defaultBranch} ブランチへ直接 commit・push します。PR は作りません。`;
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
  const reverts = items.filter((item) => item.kind === "revert").length;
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
    reverts: reverts > 0 ? `反映を戻す案が ${reverts} 件あります` : null,
    loosens: loosens > 0 ? `検証を緩める変更を含む案が ${loosens} 件あります` : null,
  };
}

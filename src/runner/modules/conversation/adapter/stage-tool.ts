import { z } from "zod";
import type { Result } from "neverthrow";
import {
  reportedConversationStages,
  invalidConversationStageMessage,
  type ReportedConversationStage,
  type StageApprovalInput,
  type StageReportResult,
} from "../../../../shared/activity/stage";
import type { AppToolRegistry } from "../../../../shared/agent-tools";
import type { WorktreeChanges } from "./worktree-changes";

const input = {
  stage: z.string(),
  issues: z.array(z.number().int().positive()).optional(),
  auto_merge: z.boolean().optional(),
};
const recorded = { text: "記録しました", isError: false };
const autoMergedRecorded = { text: "記録しました。自動でマージし直します。", isError: false };
const autoMergeLimitRecorded = {
  text: "記録しました。自動でマージし直す回数の上限に達したため、開発者の承認を待ちます。",
  isError: false,
};
const stageSet: ReadonlySet<string> = new Set(reportedConversationStages);
const inputArrived = {
  text: "完了を確かめているあいだに開発者から新しい入力が届いたので、完了を記録しませんでした。その入力に応えてください。",
  isError: true,
};
const withdrawn = {
  text: "取り下げの会話なので工程を記録しませんでした。開発者が続きを送ると応答に戻ります。",
  isError: true,
};
const mergeInputArrived = {
  text: "マージ承認を確かめているあいだに開発者から新しい入力が届いたので、マージ承認を記録しませんでした。その入力に応えてください。",
  isError: true,
};
const issuesOnlyForMerge = {
  text: "issues は merge_approval を知らせるときだけ指定できます。",
  isError: true,
};
const autoMergeOnlyForMerge = {
  text: "auto_merge は merge_approval を知らせるときだけ指定できます。",
  isError: true,
};
const invalidAutoMerge = {
  text: "auto_merge は true か false で指定してください。",
  isError: true,
};
const autoMergeUnavailable = {
  text: "auto_merge は、マージの衝突を解いたあとにだけ指定できます。auto_merge を付けずに merge_approval を知らせ直してください。",
  isError: true,
};
const invalidIssues = {
  text: "issues は正の整数の配列で、重複なく指定してください。",
  isError: true,
};
const mergeWithoutWorktree = {
  text: "マージ承認を知らせるには、作業場所が worktree である必要があります。",
  isError: true,
};
const mergeWithPullRequests = {
  text: "PR がある会話ではマージ承認を使えません。PR を merge するか閉じてから、もう一度お知らせください。",
  isError: true,
};

function uncommittedDoneMessage(paths: readonly string[]): string {
  return `作業場所に未コミットの変更が ${paths.length} 件あるので、完了を記録しませんでした (例: ${paths.slice(0, 3).join("、")})。変更をコミットして依頼どおりに反映してから、もう一度 done を知らせてください。自分の作業でない変更は、コミットせずに扱いを開発者に確かめてください。開発者が変更を残したまま終えると決めたときは、done を知らせず、取り下げるよう開発者に伝えてください。`;
}
function uncommittedMergeMessage(paths: readonly string[]): string {
  return `作業場所に未コミットの変更が ${paths.length} 件あるので、マージ承認を記録しませんでした (例: ${paths.slice(0, 3).join("、")})。変更をコミットしてから、もう一度 merge_approval を知らせてください。`;
}

function validIssues(value: unknown): number[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const issues: number[] = [];
  const seen = new Set<number>();
  for (const item of value) {
    if (typeof item !== "number" || !Number.isSafeInteger(item) || item <= 0) return null;
    if (seen.has(item)) return null;
    seen.add(item);
    issues.push(item);
  }
  return issues;
}

export function registerStageTool(
  registry: AppToolRegistry,
  deps: {
    conversation(
      conversationId: string,
    ): { worktreeId: string | null; cwd: string; lastSeq: number } | null;
    worktree(id: string): { id: string; branch: string; removedAt: number | null } | null;
    uncommittedChanges: WorktreeChanges;
    headCommit(cwd: string): Promise<Result<string, string>>;
    countedPullRequests(conversationId: string): number;
    resolvingSince(conversationId: string): number | null;
    report(
      conversationId: string,
      stage: ReportedConversationStage,
      inputAfterSeq?: number,
      approval?: StageApprovalInput,
    ): StageReportResult;
    changed(id: string, parts?: ("stage" | "merge")[]): void;
    queueChanged(id: string): void;
    wakeQueue(id: string): void;
    log(conversationId: string, message: string, error: string): void;
  },
): void {
  async function acceptDone(conversationId: string) {
    const conversation = deps.conversation(conversationId);
    if (conversation?.worktreeId) {
      const paths = await deps.uncommittedChanges(conversation.cwd);
      if (paths.isErr())
        deps.log(
          conversationId,
          "未コミットの変更を数えられなかったので、検査せずに完了を記録します。",
          paths.error,
        );
      else if (paths.value.length > 0)
        return { text: uncommittedDoneMessage(paths.value), isError: true };
    }
    const result = deps.report(conversationId, "done", conversation?.lastSeq);
    if (result === "input_arrived") return inputArrived;
    if (result === "withdrawn") return withdrawn;
    if (result === "recorded") {
      deps.changed(conversationId, ["stage", "merge"]);
      deps.queueChanged(conversationId);
    }
    return recorded;
  }

  async function acceptMergeApproval(
    conversationId: string,
    rawIssues: unknown,
    autoMerge: boolean,
  ) {
    const conversation = deps.conversation(conversationId);
    if (!conversation?.worktreeId) return mergeWithoutWorktree;
    const worktree = deps.worktree(conversation.worktreeId);
    if (!worktree || worktree.removedAt !== null) return mergeWithoutWorktree;
    const paths = await deps.uncommittedChanges(conversation.cwd);
    if (paths.isErr())
      deps.log(
        conversationId,
        "未コミットの変更を数えられなかったので、検査せずにマージ承認を記録します。",
        paths.error,
      );
    else if (paths.value.length > 0)
      return { text: uncommittedMergeMessage(paths.value), isError: true };
    const issues = validIssues(rawIssues);
    if (issues === null) return invalidIssues;
    if (deps.countedPullRequests(conversationId) > 0) return mergeWithPullRequests;
    const head = await deps.headCommit(conversation.cwd);
    if (head.isErr()) {
      deps.log(conversationId, "作業場所の HEAD を確認できませんでした。", head.error);
      return {
        text: `マージ承認を記録できませんでした。作業場所の HEAD を確認できません: ${head.error}`,
        isError: true,
      };
    }
    const result = deps.report(conversationId, "merge_approval", conversation.lastSeq, {
      worktreeId: worktree.id,
      branch: worktree.branch,
      commit: head.value,
      issues,
      ...(autoMerge ? { autoMerge: true } : {}),
    });
    if (result === "input_arrived") return mergeInputArrived;
    if (result === "auto_merge_unavailable") return autoMergeUnavailable;
    if (result === "auto_merged") {
      deps.changed(conversationId, ["stage", "merge"]);
      deps.queueChanged(conversationId);
      deps.wakeQueue(conversationId);
      return autoMergedRecorded;
    }
    if (result === "auto_merge_limit") {
      deps.changed(conversationId, ["stage", "merge"]);
      deps.queueChanged(conversationId);
      return autoMergeLimitRecorded;
    }
    if (result === "recorded") deps.changed(conversationId, ["stage", "merge"]);
    else deps.changed(conversationId, ["merge"]);
    deps.queueChanged(conversationId);
    return recorded;
  }

  registry.register(
    {
      name: "report_conversation_stage",
      description:
        "この会話の工程 (reply / design / design_review / implement / impl_review / merge_approval / done) を mantra に知らせます。mantra は工程で一覧のカラムを決めます。merge_approval を知らせるときは、実装と検証が終わった証跡 (画面のスクリーンショットと API の実行結果) を会話に並べてから知らせ、対象の issue があれば issues に番号を渡してください。マージと issue の close はアプリが行います。マージの衝突を解いたあと、振る舞いやテストを変えておらず証跡も取り直さないときは、merge_approval を auto_merge: true で知らせると、開発者の承認を待たずにマージし直します。",
      input,
      alwaysLoad: true,
      autoAllow: true,
      handler: async (value, context) => {
        const base = z.object({ stage: z.string() }).safeParse(value);
        if (!base.success || !stageSet.has(base.data.stage))
          return { text: invalidConversationStageMessage, isError: true };
        const stage = base.data.stage as ReportedConversationStage;
        const rawIssues = (value as { issues?: unknown }).issues;
        const rawAutoMerge = (value as { auto_merge?: unknown }).auto_merge;
        if (rawIssues !== undefined && stage !== "merge_approval") return issuesOnlyForMerge;
        if (rawAutoMerge !== undefined && stage !== "merge_approval") return autoMergeOnlyForMerge;
        if (rawAutoMerge !== undefined && typeof rawAutoMerge !== "boolean")
          return invalidAutoMerge;
        const parsed = z.object(input).safeParse(value);
        if (!parsed.success) return invalidIssues;
        if (stage === "merge_approval") {
          const autoMerge = rawAutoMerge === true;
          if (autoMerge && deps.resolvingSince(context.conversationId) === null)
            return autoMergeUnavailable;
          return acceptMergeApproval(context.conversationId, parsed.data.issues, autoMerge);
        }
        if (stage === "done") return acceptDone(context.conversationId);
        const reported = deps.report(context.conversationId, stage);
        if (reported === "withdrawn") return withdrawn;
        if (reported === "recorded") {
          deps.changed(context.conversationId, ["stage", "merge"]);
          deps.queueChanged(context.conversationId);
        }
        return recorded;
      },
    },
    ["chat"],
  );
}

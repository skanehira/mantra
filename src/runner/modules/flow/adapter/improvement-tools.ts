import { z } from "zod";
import type { AppToolRegistry } from "../../conversation/usecase/app-tool-registry";
import {
  improvementStates,
  maxRejectReasonLength,
  type Improvement,
  type LastApply,
} from "../../../../shared/api/improvements";
import type { createImprovementReader } from "../../../../shared/improvements/read-repository";
import {
  improvementSubagentRefusal,
  improvementThreadRefusal,
} from "../../../../shared/improvements/tools";
import type { createImprovementActions } from "../usecase/improvement-actions";

const accepted = (text: string) => ({ text, isError: false });
const rejected = (text: string) => ({ text, isError: true });
const notFoundText = "改善案が見つかりません。improvement_list で一覧を確認してください。";

const listShape = { state: improvementStates.optional() };
const listSchema = z.strictObject(listShape);
const viewShape = { id: z.string().min(1) };
const viewSchema = z.strictObject(viewShape);
const adoptShape = { id: z.string().min(1), adopted: z.boolean() };
const adoptSchema = z.strictObject(adoptShape);
const rejectShape = { id: z.string().min(1), reason: z.string() };
const rejectSchema = z.strictObject(rejectShape);
const roundShape = {
  action: z.enum(["start", "retry"]),
  pick_limit: z.number().int().min(1).optional(),
};
const roundSchema = z.strictObject(roundShape);

function summarizeImprovement(improvement: Improvement) {
  return {
    id: improvement.id,
    title: improvement.title,
    state: improvement.state,
    source: improvement.source,
    target: improvement.target,
    project: improvement.project,
    repository: improvement.repository,
    loosensVerification: improvement.loosensVerification,
    lessons: improvement.lessons.length,
    items: improvement.items.map((item) => ({
      id: item.id,
      path: item.path,
      replying: item.replying,
      error: item.error,
    })),
    createdAt: improvement.createdAt,
  };
}

function summarizeLastApply(lastApply: LastApply | null) {
  if (lastApply === null) return null;
  return {
    id: lastApply.id,
    state: lastApply.state,
    appliedCount: lastApply.appliedCount,
    failures: lastApply.failures.map(({ repository, path, range, reason }) => ({
      repository,
      path,
      range,
      reason,
    })),
    replying: lastApply.replying,
    createdAt: lastApply.createdAt,
    finishedAt: lastApply.finishedAt,
  };
}

const actionErrorText = (error: { code: string; message: string }) =>
  error.code === "not_found" ? notFoundText : error.message;

export type ImprovementToolDependencies = {
  reader: Pick<ReturnType<typeof createImprovementReader>, "list" | "detail" | "lastApply">;
  actions: Pick<
    ReturnType<typeof createImprovementActions>,
    "adopt" | "reject" | "startRound" | "retryRound"
  >;
  conversation: (id: string) => { kind: string } | null;
};

export function registerImprovementTools(
  registry: Pick<AppToolRegistry, "register">,
  deps: ImprovementToolDependencies,
): void {
  const usable = (context: { conversationId: string; subagent?: boolean }): string | null => {
    if (context.subagent === true) return improvementSubagentRefusal;
    const conversation = deps.conversation(context.conversationId);
    if (!conversation || conversation.kind !== "chat") return improvementThreadRefusal;
    return null;
  };

  registry.register(
    {
      name: "improvement_list",
      description:
        "改善案の一覧を返します。state を省略すると反映していない改善案 (open・adopted・applying) を返し、指定するとその状態の改善案だけを返します。作った時刻の新しい順に並び、改善案の概要と前回の反映の結果 (lastApply) を返します。",
      input: listShape,
      alwaysLoad: true,
      autoAllow: true,
      async handler(value, context) {
        const refused = usable(context);
        if (refused) return rejected(refused);
        const parsed = listSchema.safeParse(value);
        if (!parsed.success)
          return rejected(
            "state は open・adopted・applying・applied・rejected のどれかにしてください。",
          );
        const improvements = await deps.reader.list(
          parsed.data.state === undefined ? undefined : [parsed.data.state],
        );
        return accepted(
          JSON.stringify({
            improvements: improvements.map(summarizeImprovement),
            lastApply: summarizeLastApply(deps.reader.lastApply()),
          }),
        );
      },
    },
    ["chat"],
  );

  registry.register(
    {
      name: "improvement_view",
      description: "改善案を 1 件、詳細 (本文・変更の背景・差分・コメント・教訓) を返します。",
      input: viewShape,
      alwaysLoad: true,
      autoAllow: true,
      async handler(value, context) {
        const refused = usable(context);
        if (refused) return rejected(refused);
        const parsed = viewSchema.safeParse(value);
        if (!parsed.success) return rejected("id を指定してください。");
        const detail = await deps.reader.detail(parsed.data.id);
        if (!detail) return rejected(notFoundText);
        return accepted(JSON.stringify(detail));
      },
    },
    ["chat"],
  );

  registry.register(
    {
      name: "improvement_adopt",
      description:
        "改善案を採用する (adopted=true) か、採用を取り消す (adopted=false) ツールです。開発者が頼んだときだけ呼んでください。反映は画面で行います。",
      input: adoptShape,
      alwaysLoad: true,
      autoAllow: true,
      async handler(value, context) {
        const refused = usable(context);
        if (refused) return rejected(refused);
        const parsed = adoptSchema.safeParse(value);
        if (!parsed.success) return rejected("id と adopted (真偽) を指定してください。");
        const result = await deps.actions.adopt(parsed.data.id, parsed.data.adopted);
        if (result.isErr()) return rejected(actionErrorText(result.error));
        return accepted(JSON.stringify({ id: parsed.data.id, state: result.value.state }));
      },
    },
    ["chat"],
  );

  registry.register(
    {
      name: "improvement_reject",
      description:
        "改善案を理由を書いて却下するツールです。開発者が頼んだときだけ呼んでください。理由は 1〜500 文字で、無ければ ask_developer で聞いてください。",
      input: rejectShape,
      alwaysLoad: true,
      autoAllow: true,
      async handler(value, context) {
        const refused = usable(context);
        if (refused) return rejected(refused);
        const parsed = rejectSchema.safeParse(value);
        if (!parsed.success) return rejected("id と却下の理由を指定してください。");
        if (parsed.data.reason.trim() === "") return rejected("却下の理由を書いてください。");
        if (Array.from(parsed.data.reason).length > maxRejectReasonLength)
          return rejected("却下の理由は 500 文字までにしてください。");
        const result = await deps.actions.reject(parsed.data.id, parsed.data.reason);
        if (result.isErr()) return rejected(actionErrorText(result.error));
        return accepted(JSON.stringify({ id: parsed.data.id, state: result.value.state }));
      },
    },
    ["chat"],
  );

  registry.register(
    {
      name: "improvement_round",
      description:
        "改善案を作る回を始めるツールです。action=start で手動の回を始め、pick_limit に 1 以上の整数を渡すと拾う会話の件数をその数にします (改善を止めているときは必須)。action=retry は作れなかった改善案のやり直しの回を始めます。開発者が頼んだときだけ呼んでください。",
      input: roundShape,
      alwaysLoad: true,
      autoAllow: true,
      async handler(value, context) {
        const refused = usable(context);
        if (refused) return rejected(refused);
        const parsed = roundSchema.safeParse(value);
        if (!parsed.success) {
          const record =
            typeof value === "object" && value !== null && !Array.isArray(value)
              ? (value as Record<string, unknown>)
              : null;
          if (!record || (record.action !== "start" && record.action !== "retry"))
            return rejected("action は start か retry にしてください。");
          if (
            record.pick_limit !== undefined &&
            !(
              typeof record.pick_limit === "number" &&
              Number.isInteger(record.pick_limit) &&
              record.pick_limit >= 1
            )
          )
            return rejected("pick_limit は 1 以上の整数で指定してください。");
          return rejected("action と pick_limit だけを指定してください。");
        }
        if (parsed.data.action === "retry" && parsed.data.pick_limit !== undefined)
          return rejected("retry のときは pick_limit を指定しないでください。");
        const result =
          parsed.data.action === "start"
            ? await deps.actions.startRound(parsed.data.pick_limit)
            : await deps.actions.retryRound();
        if (result.isErr()) return rejected(actionErrorText(result.error));
        return accepted(JSON.stringify({ started: true }));
      },
    },
    ["chat"],
  );
}

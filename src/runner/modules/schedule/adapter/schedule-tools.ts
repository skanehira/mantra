import { z } from "zod";
import type { AppToolRegistry } from "../../conversation/usecase/app-tool-registry";
import { agentSchema, apiProviderSchema } from "../../../../shared/agent";
import type { ScheduleApiError } from "../../../../shared/schedule/api";
import {
  scheduleSubagentRefusal,
  scheduleToolTargetSchema,
  toolTask,
  type ScheduleToolTarget,
} from "../../../../shared/schedule/task";
import { timingInputSchema } from "../../../../shared/schedule/timing";
import type { ScheduleService } from "../usecase/schedule-service";

const accepted = (text: string) => ({ text, isError: false });
const rejected = (text: string) => ({ text, isError: true });

const createShape = {
  title: z.string(),
  prompt: z.string(),
  timing: timingInputSchema,
  target: scheduleToolTargetSchema,
  agent: agentSchema.nullable().optional(),
  api_provider: apiProviderSchema.nullable().optional(),
  model: z.string().nullable().optional(),
};
const createSchema = z.strictObject(createShape);

const listShape = {
  active: z.boolean().optional(),
  limit: z.number().int().min(1).max(500).optional(),
  offset: z.number().int().min(0).optional(),
};
const listSchema = z.strictObject(listShape);

const viewShape = { id: z.string().min(1) };
const viewSchema = z.strictObject(viewShape);

const editShape = {
  id: z.string().min(1),
  action: z.enum(["update", "delete"]),
  title: z.string().optional(),
  prompt: z.string().optional(),
  timing: timingInputSchema.optional(),
  target: scheduleToolTargetSchema.optional(),
  agent: agentSchema.nullable().optional(),
  api_provider: apiProviderSchema.nullable().optional(),
  model: z.string().nullable().optional(),
  active: z.boolean().optional(),
  expected_revision: z.number().int().min(1).optional(),
};
const editSchema = z.strictObject(editShape);

const threadRefusal = "この会話では定期タスクを扱えません。開発者が始めた会話で使ってください。";

function errorText(error: ScheduleApiError, forTool: "create" | "edit" | "view"): string {
  if (forTool === "edit" && error.details?.reason === "revision_mismatch")
    return "ほかでタスクが変わっています。schedule_view で読み直してから、もう一度お願いします。";
  if (error.code === "not_found")
    return "定期タスクが見つかりません。schedule_list で一覧を確認してください。";
  return error.message;
}

export type ScheduleToolDependencies = {
  service: ScheduleService;
  conversation: (id: string) => { kind: string } | null;
};

const toolContext = (context: {
  conversationId: string;
  projectId: string;
  subagent?: boolean;
}) => ({
  conversationId: context.conversationId,
  projectId: context.projectId,
});

export function registerScheduleTools(
  registry: Pick<AppToolRegistry, "register">,
  deps: ScheduleToolDependencies,
): void {
  const usable = (context: { conversationId: string; subagent?: boolean }): string | null => {
    if (context.subagent === true) return scheduleSubagentRefusal;
    const conversation = deps.conversation(context.conversationId);
    if (!conversation || conversation.kind !== "chat") return threadRefusal;
    return null;
  };
  const timeZone = () => deps.service.timeZone;

  registry.register(
    {
      name: "schedule_create",
      description:
        "定期タスクを作ります。開発者が頼んだときだけ作ってください。時刻になると、決めた指示を配達先の会話に届けます。時刻は Mac のタイムゾーンで解釈し、1 回 (once: at はずれ付きの RFC 3339)・N 分/時間ごと (every)・毎日 (daily)・毎週 (weekly)・毎月 (monthly)・cron (5 項目) で指定できます。配達先は、最初の実行で作って使い回す会話 (new_once) と実行のたびに新しい会話を作る (new) の 2 種で、どちらも呼び出した会話のプロジェクトに会話を作ります。既存の会話やこの会話を配達先にはできません。エージェントと API プロバイダーとモデルは agent (claude か codex) と api_provider (claude なら default・ollama-cloud・fireworks、codex なら null) と model (空は接続先の既定) を 3 つとも指定するか、3 つとも省略するか null にしてプロジェクトの設定に従わせます。会話 ID やプロジェクトの ID は引数で指定しません。作ったタスクの編集の会話は、呼び出したこの会話になります。",
      input: createShape,
      alwaysLoad: true,
      autoAllow: true,
      async handler(value, context) {
        const refused = usable(context);
        if (refused) return rejected(refused);
        const parsed = createSchema.safeParse(value);
        if (!parsed.success)
          return rejected(
            "題名・指示・実行時刻・配達先を正しい形で指定してください。配達先は new_once か new のどちらかにしてください。",
          );
        const target = deps.service.resolveToolTarget(
          parsed.data.target as ScheduleToolTarget,
          toolContext(context),
        );
        const result = await deps.service.createTask({
          title: parsed.data.title,
          prompt: parsed.data.prompt,
          timing: parsed.data.timing,
          target,
          agent: parsed.data.agent,
          apiProvider: parsed.data.api_provider,
          model: parsed.data.model,
          actorConversationId: context.conversationId,
        });
        if (result.isErr()) return rejected(errorText(result.error.body.error, "create"));
        return accepted(JSON.stringify(toolTask(result.value, timeZone())));
      },
    },
    ["chat"],
  );

  registry.register(
    {
      name: "schedule_list",
      description:
        "定期タスクの一覧を返します。active が真なら有効なタスクだけ、偽なら一時停止と終了のタスクだけを返します。有効なタスクは次の回の早い順、一時停止と終了は更新の新しい順に並びます。",
      input: listShape,
      alwaysLoad: true,
      autoAllow: true,
      async handler(value, context) {
        const refused = usable(context);
        if (refused) return rejected(refused);
        const parsed = listSchema.safeParse(value);
        if (!parsed.success)
          return rejected("limit は 1〜500、offset は 0 以上の整数で指定してください。");
        const limit = parsed.data.limit ?? 100;
        const offset = parsed.data.offset ?? 0;
        const tasks = deps.service.listTasks({ active: parsed.data.active, limit, offset });
        const total = deps.service.totalTasks(parsed.data.active);
        return accepted(
          JSON.stringify({
            items: tasks.map((task) => toolTask(task, timeZone())),
            total,
            limit,
            offset,
          }),
        );
      },
    },
    ["chat"],
  );

  registry.register(
    {
      name: "schedule_view",
      description: "定期タスクを 1 件、詳細 (次の回と最後の配達を含む) を返します。",
      input: viewShape,
      alwaysLoad: true,
      autoAllow: true,
      async handler(value, context) {
        const refused = usable(context);
        if (refused) return rejected(refused);
        const parsed = viewSchema.safeParse(value);
        if (!parsed.success) return rejected("id を指定してください。");
        const task = deps.service.repo.get(parsed.data.id);
        if (!task)
          return rejected("定期タスクが見つかりません。schedule_list で一覧を確認してください。");
        return accepted(JSON.stringify(toolTask(task, timeZone())));
      },
    },
    ["chat"],
  );

  registry.register(
    {
      name: "schedule_edit",
      description:
        "定期タスクを変える (action=update) か、消す (action=delete) ツールです。開発者が頼んだときだけ変えてください。定期タスクとして届いた指示の続きで、そのタスクを一時停止・削除・変更することは、開発者が頼んだとみなします。update は変える項目を 1 つ以上指定します。active=false で一時停止、active=true で再開します。timing を変えると次の回を求め直し、終了したタスクは有効に戻ります。配達先は new_once か new のどちらかで、既存の会話やこの会話には変えられません。agent と api_provider と model は 3 つとも指定して組を変え、3 つとも null にするとプロジェクトの設定に従うに戻します。expected_revision を付けると、保存済みの版と合わないときは何も書かずに断ります。",
      input: editShape,
      alwaysLoad: true,
      autoAllow: true,
      async handler(value, context) {
        const refused = usable(context);
        if (refused) return rejected(refused);
        const parsed = editSchema.safeParse(value);
        if (!parsed.success)
          return rejected(
            "id と action (update か delete) を正しい形で指定してください。配達先は new_once か new のどちらかにしてください。",
          );
        const input = parsed.data;
        if (input.action === "delete") {
          if (
            input.title !== undefined ||
            input.prompt !== undefined ||
            input.timing !== undefined ||
            input.target !== undefined ||
            input.agent !== undefined ||
            input.api_provider !== undefined ||
            input.model !== undefined ||
            input.active !== undefined
          )
            return rejected("delete のときは変える項目を指定しないでください。");
          const result = await deps.service.removeTask(input.id, {
            expectedRevision: input.expected_revision,
          });
          if (result.isErr()) return rejected(errorText(result.error.body.error, "edit"));
          return accepted(JSON.stringify({ id: input.id, deleted: true }));
        }
        if (
          input.title === undefined &&
          input.prompt === undefined &&
          input.timing === undefined &&
          input.target === undefined &&
          input.agent === undefined &&
          input.api_provider === undefined &&
          input.model === undefined &&
          input.active === undefined
        )
          return rejected("変える項目を 1 つ以上指定してください。");
        const result = await deps.service.editTask(input.id, {
          expectedRevision: input.expected_revision,
          title: input.title,
          prompt: input.prompt,
          timing: input.timing,
          target:
            input.target === undefined
              ? undefined
              : deps.service.resolveToolTarget(
                  input.target as ScheduleToolTarget,
                  toolContext(context),
                ),
          agent: input.agent,
          apiProvider: input.api_provider,
          model: input.model,
          active: input.active,
          actorConversationId: context.conversationId,
        });
        if (result.isErr()) return rejected(errorText(result.error.body.error, "edit"));
        return accepted(JSON.stringify(toolTask(result.value, timeZone())));
      },
    },
    ["chat"],
  );
}

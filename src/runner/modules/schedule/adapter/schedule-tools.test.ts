import { afterEach, describe, expect, it } from "vite-plus/test";
import { eq } from "drizzle-orm";
import { err, ok } from "neverthrow";
import {
  apiProviderKeyMissingMessage,
  claudeModelList,
  type AgentModels,
} from "../../../../shared/agent";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
} from "../../../../shared/db/test-helpers";
import { conversations, projects, workspaces } from "../../../../shared/db/schema";
import type { AgentPort } from "../../conversation/domain/agent-port";
import type { ConversationRuntime } from "../../conversation/usecase/runtime";
import { AppToolRegistry } from "../../conversation/usecase/app-tool-registry";
import { ManualClock } from "../../../../test/manual-clock";
import { createScheduleRepository } from "./schedule-repository";
import { createScheduleService } from "../usecase/schedule-service";
import { registerScheduleTools } from "./schedule-tools";

const TZ = "Asia/Tokyo";
const T0 = Date.parse("2026-12-27T08:00:00+09:00");

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const availableProviders: AgentModels["apiProviders"] = [
  { id: "default", available: true },
  { id: "ollama-cloud", available: true },
  { id: "fireworks", available: true },
];

const defaultModels: AgentPort["models"] = async (agent, apiProvider) => {
  if (agent === "claude") {
    if (apiProvider === "ollama-cloud")
      return ok({
        models: [
          {
            id: "deepseek-v4.1-flash:1214",
            displayName: "deepseek-v4.1-flash:1214 (既定)",
            isDefault: true,
            apiProvider: "ollama-cloud",
          },
          {
            id: "qwen3:235b",
            displayName: "qwen3:235b",
            isDefault: false,
            apiProvider: "ollama-cloud",
          },
        ],
        apiProviders: availableProviders,
      });
    if (apiProvider === "fireworks")
      return ok({
        models: [
          {
            id: "deepseek-v4p1-flash-1214-ultrafast",
            displayName: "deepseek-v4p1-flash-1214-ultrafast (既定)",
            isDefault: true,
            apiProvider: "fireworks",
          },
        ],
        apiProviders: availableProviders,
      });
    return ok({ models: [...claudeModelList], apiProviders: availableProviders });
  }
  return ok({
    models: [{ id: "gpt-5-codex", displayName: "gpt-5-codex", isDefault: true, apiProvider: null }],
    apiProviders: [],
  });
};

function fixture(options: { models?: AgentPort["models"] } = {}) {
  const home = createTempHome();
  const opened = openMigratedDatabase(home);
  const clock = new ManualClock(T0);
  const registry = new AppToolRegistry();
  const service = (() => {
    clock.time = T0;
    opened.db
      .insert(workspaces)
      .values({ id: "w", name: "既定", createdAt: 1 })
      .onConflictDoNothing()
      .run();
    opened.db
      .insert(projects)
      .values({
        workspaceId: "w",
        id: "p",
        name: "shop-api",
        path: home,
        defaultBranch: "main",
      })
      .run();
    opened.db
      .insert(conversations)
      .values({
        id: "c1",
        projectId: "p",
        kind: "chat",
        title: "デプロイの確認",
        cwd: home,
        runState: "idle",
      })
      .run();
    opened.db
      .insert(conversations)
      .values({
        id: "t1",
        projectId: "p",
        kind: "thread",
        parentConversationId: "c1",
        title: "スレッド",
        cwd: home,
        runState: "idle",
      })
      .run();
    return createScheduleService({
      repo: createScheduleRepository(opened.sqlite),
      runtime: {} as ConversationRuntime,
      models: options.models ?? defaultModels,
      clock,
      id: (() => {
        let next = 0;
        return () => `task-${++next}`;
      })(),
      timeZone: TZ,
      changed: () => {},
      log: () => {},
      worktree: {
        git: {} as never,
        activity: {} as never,
        now: () => clock.now(),
        id: () => "worktree",
        fetchDeadline: () => AbortSignal.timeout(5_000),
        directoryIdentity: () => null,
        reserveDirectory: async () => null,
        withDirectory: async () => null,
        removeEmptyDirectory: async () => {},
        checkoutIdentity: () => null,
        log: () => {},
      },
    });
  })();
  registerScheduleTools(registry, {
    service,
    conversation: (id) => {
      const row = opened.db
        .select({ kind: conversations.kind })
        .from(conversations)
        .where(eq(conversations.id, id))
        .get();
      return row ?? null;
    },
  });
  cleanups.push(() => {
    service.stop();
    opened.close();
    removeTempHome(home);
  });
  const tool = (name: string) => registry.all("chat").find((entry) => entry.name === name)!;
  const context = { conversationId: "c1", projectId: "p" };
  const call = async (
    name: string,
    input: unknown,
    ctx: { conversationId: string; projectId: string } = context,
  ) => {
    const result = await tool(name).handler(input, ctx);
    return {
      isError: result.isError,
      text: result.text,
      json: result.isError ? null : (JSON.parse(result.text) as any),
    };
  };
  return {
    get db() {
      return opened.db;
    },
    get sqlite() {
      return opened.sqlite;
    },
    get registry() {
      return registry;
    },
    get clock() {
      return clock;
    },
    tool,
    call,
  };
}

describe("定期タスクの AI のツール", () => {
  it("chat の主の AI にだけ 4 つのツールを渡し、alwaysLoad と autoAllow を真にする", () => {
    const f = fixture();
    f.tool("schedule_create");
    const chat = f.registry.all("chat").filter((entry) => entry.name.startsWith("schedule_"));
    const thread = f.registry.all("thread").filter((entry) => entry.name.startsWith("schedule_"));
    expect(chat.map((entry) => entry.name)).toEqual([
      "schedule_create",
      "schedule_list",
      "schedule_view",
      "schedule_edit",
    ]);
    expect(thread).toEqual([]);
    expect(
      chat.map((entry) => ({
        name: entry.name,
        alwaysLoad: entry.alwaysLoad,
        autoAllow: entry.autoAllow,
      })),
    ).toEqual([
      { name: "schedule_create", alwaysLoad: true, autoAllow: true },
      { name: "schedule_list", alwaysLoad: true, autoAllow: true },
      { name: "schedule_view", alwaysLoad: true, autoAllow: true },
      { name: "schedule_edit", alwaysLoad: true, autoAllow: true },
    ]);
  });

  it("スレッドからは断る", async () => {
    const f = fixture();
    const fromThread = await f.call(
      "schedule_create",
      {
        title: "確認",
        prompt: "状態を見て",
        timing: { kind: "daily", time: "09:00" },
        target: { kind: "new_once" },
      },
      { conversationId: "t1", projectId: "p" },
    );
    expect(fromThread).toEqual({
      isError: true,
      text: "この会話では定期タスクを扱えません。開発者が始めた会話で使ってください。",
      json: null,
    });
  });

  it("作成・一覧・表示・更新・一時停止・再開・削除ができ、関わった会話を残す", async () => {
    const f = fixture();
    const created = await f.call("schedule_create", {
      title: "デプロイの確認",
      prompt: "状態を確認してください。",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new_once" },
    });
    expect(created.isError).toBe(false);
    expect(created.json).toEqual({
      id: "task-1",
      title: "デプロイの確認",
      prompt: "状態を確認してください。",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new_once", project_id: "p" },
      agent: null,
      api_provider: null,
      model: null,
      status: "active",
      next_run_at: "2026-12-27T09:00:00+09:00",
      next_run_local: "2026-12-27 09:00",
      revision: 1,
      updated_at: "2026-12-27T08:00:00+09:00",
      last_delivery: null,
    });
    expect(
      f.sqlite.prepare("SELECT task_id, conversation_id FROM scheduled_task_involvements").all(),
    ).toEqual([{ task_id: "task-1", conversation_id: "c1" }]);
    expect(
      f.sqlite
        .prepare(
          "SELECT edit_conversation_id AS editConversationId FROM scheduled_tasks WHERE id = ?",
        )
        .get("task-1"),
    ).toEqual({ editConversationId: "c1" });
    const viewed = await f.call("schedule_view", { id: "task-1" });
    expect(viewed.json).toEqual(created.json);
    const updated = await f.call("schedule_edit", {
      id: "task-1",
      action: "update",
      title: "デプロイの確認 2",
    });
    expect(updated.json).toMatchObject({ title: "デプロイの確認 2" });
    const paused = await f.call("schedule_edit", {
      id: "task-1",
      action: "update",
      active: false,
    });
    expect(paused.json).toMatchObject({
      status: "paused",
      next_run_at: null,
      next_run_local: null,
      revision: 3,
    });
    const resumed = await f.call("schedule_edit", {
      id: "task-1",
      action: "update",
      active: true,
    });
    expect(resumed.json).toMatchObject({
      status: "active",
      next_run_at: "2026-12-27T09:00:00+09:00",
      revision: 4,
    });
    const listed = await f.call("schedule_list", {});
    expect(listed.json).toEqual({
      items: [resumed.json],
      total: 1,
      limit: 100,
      offset: 0,
    });
    const deleted = await f.call("schedule_edit", {
      id: "task-1",
      action: "delete",
    });
    expect(deleted.json).toEqual({ id: "task-1", deleted: true });
    const missing = await f.call("schedule_view", { id: "task-1" });
    expect(missing).toEqual({
      isError: true,
      text: "定期タスクが見つかりません。schedule_list で一覧を確認してください。",
      json: null,
    });
  });

  it("配達先に new_once と new を選べる", async () => {
    const f = fixture();
    const once = await f.call("schedule_create", {
      title: "使い回す",
      prompt: "確認",
      timing: { kind: "every", amount: 15, unit: "minutes" },
      target: { kind: "new_once" },
    });
    expect(once.json.target).toEqual({ kind: "new_once", project_id: "p" });
    expect(once.json.next_run_at).toBe("2026-12-27T08:15:00+09:00");
    const each = await f.call("schedule_create", {
      title: "毎回作る",
      prompt: "確認",
      timing: { kind: "cron", expression: "0 9 * * 1-5" },
      target: { kind: "new" },
    });
    expect(each.json.target).toEqual({ kind: "new", project_id: "p" });
  });

  it("一覧は有効を次の回の早い順、一時停止と終了を更新の新しい順に並べ、active で絞れる", async () => {
    const f = fixture();
    await f.call("schedule_create", {
      title: "毎日",
      prompt: "a",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new_once" },
    });
    await f.call("schedule_create", {
      title: "5 分ごと",
      prompt: "b",
      timing: { kind: "cron", expression: "*/5 * * * *" },
      target: { kind: "new_once" },
    });
    await f.call("schedule_create", {
      title: "一時停止",
      prompt: "c",
      timing: { kind: "daily", time: "12:00" },
      target: { kind: "new_once" },
    });
    await f.call("schedule_edit", { id: "task-3", action: "update", active: false });
    f.clock.time = T0 + 60_000;
    await f.call("schedule_edit", { id: "task-1", action: "update", title: "毎日 2" });
    const all = await f.call("schedule_list", {});
    expect(all.json.items.map((item: { id: string }) => item.id)).toEqual([
      "task-2",
      "task-1",
      "task-3",
    ]);
    const active = await f.call("schedule_list", { active: true });
    expect(active.json.items.map((item: { id: string }) => item.id)).toEqual(["task-2", "task-1"]);
    const inactive = await f.call("schedule_list", { active: false });
    expect(inactive.json.items.map((item: { id: string }) => item.id)).toEqual(["task-3"]);
    const page = await f.call("schedule_list", { limit: 1, offset: 1 });
    expect(page.json).toMatchObject({ total: 3, limit: 1, offset: 1 });
    expect(page.json.items.map((item: { id: string }) => item.id)).toEqual(["task-1"]);
  });

  it("過去の時刻・存在しない時刻・範囲外の数や曜日・受け付けない cron の式は作らずに理由を返す", async () => {
    const f = fixture();
    const cases: { timing: unknown; message: string }[] = [
      {
        timing: { kind: "once", at: "2026-12-26T09:00:00+09:00" },
        message: "1 回の時刻は、今より後の時刻を指定してください。",
      },
      {
        timing: { kind: "once", at: "2026-02-30T09:00:00+09:00" },
        message:
          "1 回の時刻は、ずれ付きの RFC 3339 の時刻 (例: 2026-12-27T09:00:00+09:00) で指定してください。",
      },
      {
        timing: { kind: "every", amount: 10081, unit: "minutes" },
        message: "間隔の分は 1〜10080 の整数で指定してください。",
      },
      {
        timing: { kind: "every", amount: 0, unit: "hours" },
        message: "間隔の時間は 1〜8760 の整数で指定してください。",
      },
      {
        timing: { kind: "weekly", weekdays: [8], time: "09:00" },
        message: "曜日は月曜 1 〜日曜 7 の番号で指定してください。",
      },
      {
        timing: { kind: "monthly", day: 32, time: "09:00" },
        message: "毎月の日は 1〜31 の整数で指定してください。",
      },
      {
        timing: { kind: "cron", expression: "0 9 * * MON" },
        message: "cron の曜日の欄は 0〜7 の値、範囲、間隔で指定してください。",
      },
      {
        timing: { kind: "cron", expression: "5/10 9 * * *" },
        message: "cron の分の欄は 0〜59 の値、範囲、間隔で指定してください。",
      },
      {
        timing: { kind: "cron", expression: "0 9 30 2 *" },
        message: "この cron の式は今より後に合う時刻がありません。式を確認してください。",
      },
    ];
    for (const entry of cases) {
      const result = await f.call("schedule_create", {
        title: "確認",
        prompt: "状態を見て",
        timing: entry.timing,
        target: { kind: "new_once" },
      });
      expect({ timing: entry.timing, isError: result.isError, text: result.text }).toEqual({
        timing: entry.timing,
        isError: true,
        text: entry.message,
      });
    }
    const empty = await f.call("schedule_list", {});
    expect(empty.json.total).toBe(0);
  });

  it("版が合わないときは読み直しを案内し、変える項目の無い更新と delete への項目付与を断る", async () => {
    const f = fixture();
    await f.call("schedule_create", {
      title: "確認",
      prompt: "状態を見て",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new_once" },
    });
    const mismatch = await f.call("schedule_edit", {
      id: "task-1",
      action: "update",
      title: "変える",
      expected_revision: 2,
    });
    expect(mismatch).toEqual({
      isError: true,
      text: "ほかでタスクが変わっています。schedule_view で読み直してから、もう一度お願いします。",
      json: null,
    });
    const noFields = await f.call("schedule_edit", { id: "task-1", action: "update" });
    expect(noFields).toEqual({
      isError: true,
      text: "変える項目を 1 つ以上指定してください。",
      json: null,
    });
    const deleteWithFields = await f.call("schedule_edit", {
      id: "task-1",
      action: "delete",
      title: "消す",
    });
    expect(deleteWithFields).toEqual({
      isError: true,
      text: "delete のときは変える項目を指定しないでください。",
      json: null,
    });
    const range = await f.call("schedule_list", { limit: 501 });
    expect(range).toEqual({
      isError: true,
      text: "limit は 1〜500、offset は 0 以上の整数で指定してください。",
      json: null,
    });
  });

  it("新しい会話に届けるタスクでエージェントと API プロバイダーとモデルを選べて、省略や null でプロジェクトの設定に従うに戻る", async () => {
    const f = fixture();
    const fireworks = await f.call("schedule_create", {
      title: "Fireworks",
      prompt: "確認",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new_once" },
      agent: "claude",
      api_provider: "fireworks",
      model: "deepseek-v4p1-flash-1214-ultrafast",
    });
    expect(fireworks.json).toMatchObject({
      agent: "claude",
      api_provider: "fireworks",
      model: "deepseek-v4p1-flash-1214-ultrafast",
    });
    expect(
      f.sqlite
        .prepare("SELECT agent, api_provider, model FROM scheduled_tasks WHERE id = ?")
        .get("task-1"),
    ).toEqual({
      agent: "claude",
      api_provider: "fireworks",
      model: "deepseek-v4p1-flash-1214-ultrafast",
    });
    const codex = await f.call("schedule_create", {
      title: "Codex",
      prompt: "確認",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new" },
      agent: "codex",
      api_provider: null,
      model: "gpt-5-codex",
    });
    expect(codex.json).toMatchObject({
      agent: "codex",
      api_provider: null,
      model: "gpt-5-codex",
    });
    const omitted = await f.call("schedule_create", {
      title: "省略",
      prompt: "確認",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new" },
    });
    expect(omitted.json).toMatchObject({ agent: null, api_provider: null, model: null });
    const allNull = await f.call("schedule_create", {
      title: "すべて null",
      prompt: "確認",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new" },
      agent: null,
      api_provider: null,
      model: null,
    });
    expect(allNull.json).toMatchObject({ agent: null, api_provider: null, model: null });
    const reset = await f.call("schedule_edit", {
      id: "task-1",
      action: "update",
      agent: null,
      api_provider: null,
      model: null,
    });
    expect(reset.json).toMatchObject({ agent: null, api_provider: null, model: null });
    const changed = await f.call("schedule_edit", {
      id: "task-1",
      action: "update",
      agent: "claude",
      api_provider: "default",
      model: "sonnet",
    });
    expect(changed.json).toMatchObject({
      agent: "claude",
      api_provider: "default",
      model: "sonnet",
    });
    expect((await f.call("schedule_view", { id: "task-1" })).json).toEqual(changed.json);
  });

  it("組の合わない指定は作らずに理由を返す", async () => {
    const f = fixture();
    const cases: { input: Record<string, unknown>; text: string }[] = [
      {
        input: { target: { kind: "new_once" }, agent: "claude", api_provider: null, model: null },
        text: "Claude Code を選んだときは、API プロバイダーを指定してください。",
      },
      {
        input: {
          target: { kind: "new_once" },
          agent: "codex",
          api_provider: "default",
          model: null,
        },
        text: "Codex を選んだときは、API プロバイダーを指定できません。",
      },
      {
        input: { target: { kind: "new_once" }, agent: null, api_provider: "default", model: null },
        text: "プロジェクトの設定に従うときは、API プロバイダーとモデルを指定できません。",
      },
      {
        input: { target: { kind: "new_once" }, agent: "claude", api_provider: "default" },
        text: "エージェントと API プロバイダーとモデルは 3 つとも指定するか、3 つとも省略してください。",
      },
      {
        input: { target: { kind: "new_once" }, model: "opus" },
        text: "エージェントと API プロバイダーとモデルは 3 つとも指定するか、3 つとも省略してください。",
      },
      {
        input: {
          target: { kind: "new_once" },
          agent: "claude",
          api_provider: "default",
          model: "gpt-5",
        },
        text: "Claude Code のデフォルトでは、モデルは opus・sonnet・haiku から選んでください。",
      },
      {
        input: {
          target: { kind: "new_once" },
          agent: "claude",
          api_provider: "fireworks",
          model: "other",
        },
        text: "Fireworks で使えるモデルは deepseek-v4p1-flash-1214-ultrafast だけです。",
      },
    ];
    for (const entry of cases) {
      const result = await f.call("schedule_create", {
        title: "確認",
        prompt: "状態を見て",
        timing: { kind: "daily", time: "09:00" },
        ...entry.input,
      });
      expect({ input: entry.input, result }).toEqual({
        input: entry.input,
        result: { isError: true, text: entry.text, json: null },
      });
    }
    expect((await f.call("schedule_list", {})).json.total).toBe(0);
    const newTask = await f.call("schedule_create", {
      title: "新しい",
      prompt: "確認",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new_once" },
    });
    const partial = await f.call("schedule_edit", {
      id: newTask.json.id,
      action: "update",
      agent: "claude",
    });
    expect(partial).toEqual({
      isError: true,
      text: "エージェントと API プロバイダーとモデルは 3 つとも指定するか、3 つとも省略してください。",
      json: null,
    });
  });

  it("配達先に既存の会話やこの会話を指定すると作らず・変えずに理由を返す", async () => {
    const f = fixture();
    for (const target of [
      { kind: "this_conversation" },
      { kind: "conversation", conversation_id: "c1" },
    ]) {
      const created = await f.call("schedule_create", {
        title: "確認",
        prompt: "状態を見て",
        timing: { kind: "daily", time: "09:00" },
        target,
      });
      expect(created).toEqual({
        isError: true,
        text: "題名・指示・実行時刻・配達先を正しい形で指定してください。配達先は new_once か new のどちらかにしてください。",
        json: null,
      });
    }
    expect((await f.call("schedule_list", {})).json.total).toBe(0);
    const task = await f.call("schedule_create", {
      title: "確認",
      prompt: "状態を見て",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new_once" },
    });
    for (const target of [
      { kind: "this_conversation" },
      { kind: "conversation", conversation_id: "c1" },
    ]) {
      const edited = await f.call("schedule_edit", {
        id: task.json.id,
        action: "update",
        target,
      });
      expect(edited).toEqual({
        isError: true,
        text: "id と action (update か delete) を正しい形で指定してください。配達先は new_once か new のどちらかにしてください。",
        json: null,
      });
    }
    expect((await f.call("schedule_view", { id: task.json.id })).json).toEqual(task.json);
  });

  it("キーの無い接続先と候補に無いモデルは保存せず、候補の取得に失敗したときは既定と保存済みのモデルだけを受け付ける", async () => {
    const unavailable = fixture({
      models: async () =>
        ok({
          models: [],
          apiProviders: [
            { id: "default", available: true },
            { id: "ollama-cloud", available: false },
            { id: "fireworks", available: false },
          ],
        }),
    });
    for (const provider of ["ollama-cloud", "fireworks"] as const) {
      const result = await unavailable.call("schedule_create", {
        title: "確認",
        prompt: "状態を見て",
        timing: { kind: "daily", time: "09:00" },
        target: { kind: "new_once" },
        agent: "claude",
        api_provider: provider,
        model: null,
      });
      expect(result).toEqual({
        isError: true,
        text: apiProviderKeyMissingMessage[provider],
        json: null,
      });
    }
    expect((await unavailable.call("schedule_list", {})).json.total).toBe(0);

    const f = fixture();
    const badOllama = await f.call("schedule_create", {
      title: "確認",
      prompt: "状態を見て",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new_once" },
      agent: "claude",
      api_provider: "ollama-cloud",
      model: "unknown:1",
    });
    expect(badOllama).toEqual({
      isError: true,
      text: "Ollama Cloud の候補に無いモデルです。モデルを選び直してください。",
      json: null,
    });
    const badCodex = await f.call("schedule_create", {
      title: "確認",
      prompt: "状態を見て",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new_once" },
      agent: "codex",
      api_provider: null,
      model: "unknown-model",
    });
    expect(badCodex).toEqual({
      isError: true,
      text: "Codex の候補に無いモデルです。モデルを選び直してください。",
      json: null,
    });

    let fail = false;
    const toggled = fixture({
      models: async (agent, apiProvider) => {
        if (fail && (apiProvider === "ollama-cloud" || agent === "codex"))
          return err({ message: "モデルの一覧を取得できませんでした。" });
        return defaultModels(agent, apiProvider);
      },
    });
    const savedCodex = await toggled.call("schedule_create", {
      title: "Codex",
      prompt: "確認",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new_once" },
      agent: "codex",
      api_provider: null,
      model: "gpt-5-codex",
    });
    expect(savedCodex.isError).toBe(false);
    fail = true;
    const defaultOllama = await toggled.call("schedule_create", {
      title: "既定",
      prompt: "確認",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new_once" },
      agent: "claude",
      api_provider: "ollama-cloud",
      model: "deepseek-v4.1-flash:1214",
    });
    expect(defaultOllama.isError).toBe(false);
    const unsavedOllama = await toggled.call("schedule_create", {
      title: "候補",
      prompt: "確認",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new_once" },
      agent: "claude",
      api_provider: "ollama-cloud",
      model: "qwen3:235b",
    });
    expect(unsavedOllama).toEqual({
      isError: true,
      text: "Ollama Cloud の候補に無いモデルです。モデルを選び直してください。",
      json: null,
    });
    const savedModel = await toggled.call("schedule_edit", {
      id: savedCodex.json.id,
      action: "update",
      agent: "codex",
      api_provider: null,
      model: "gpt-5-codex",
    });
    expect(savedModel.isError).toBe(false);
    const newCodex = await toggled.call("schedule_create", {
      title: "新しい Codex",
      prompt: "確認",
      timing: { kind: "daily", time: "09:00" },
      target: { kind: "new_once" },
      agent: "codex",
      api_provider: null,
      model: "gpt-5-codex",
    });
    expect(newCodex).toEqual({
      isError: true,
      text: "Codex の候補に無いモデルです。モデルを選び直してください。",
      json: null,
    });
  });
});

it("（US-103）終了した会話からは schedule_create でタスクを作れず、理由を返す", async () => {
  const f = fixture();
  f.sqlite
    .prepare(
      "UPDATE conversations SET stage = 'done', stage_changed_at = 1, stage_manual = 1 WHERE id = 'c1'",
    )
    .run();
  const result = await f.call("schedule_create", {
    title: "確認",
    prompt: "状態を見て",
    timing: { kind: "daily", time: "09:00" },
    target: { kind: "new_once" },
  });
  expect(result).toEqual({
    isError: true,
    text: "終了した会話は編集の会話にできません。",
    json: null,
  });
  expect(f.sqlite.prepare("SELECT COUNT(*) AS count FROM scheduled_tasks").get()).toEqual({
    count: 0,
  });
});

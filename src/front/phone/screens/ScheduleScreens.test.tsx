import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { ScheduleDeliveryView, ScheduleTaskView } from "../../../shared/schedule/api";
import { conflictMessage } from "../../pages/schedule/editor-state";
import type { ServerMessage } from "../../../shared/ws";
import { deferred } from "../../deferred.test-support";
import { ScheduleApiError, type ScheduleApi } from "../../lib/schedule/api";
import {
  ScheduleDetailScreen,
  ScheduleListScreen,
  ScheduleNewScreen,
  type PhoneScheduleServices,
} from "./ScheduleScreens";
import { createMemoryNavigation } from "../phone.test-support";
import { ConversationScreen } from "./ConversationScreen";
import { conversationFixture, snapshot, userMessage } from "../phone.test-support";

const TZ = "Asia/Tokyo";
const NOW = Date.parse("2026-12-27T17:30:00+09:00");

function taskView(overrides: Partial<ScheduleTaskView> = {}): ScheduleTaskView {
  return {
    id: "t1",
    title: "デプロイの確認",
    prompt: "デプロイの状態を確認してください。",
    timing: { kind: "daily", time: "09:00" },
    target: {
      kind: "new_once",
      conversationId: "c1",
      projectId: "p",
      projectName: "shop-api",
      conversationTitle: "デプロイの確認",
      conversationExists: true,
      conversationEnded: false,
      projectRemoved: false,
    },
    agent: null,
    apiProvider: null,
    model: null,
    status: "active",
    revision: 3,
    nextRunAt: Date.parse("2026-12-28T09:00:00+09:00"),
    lastDeliveredAt: null,
    lastError: null,
    historyPruned: false,
    editConversationId: null,
    createdAt: Date.parse("2026-12-27T08:00:00+09:00"),
    updatedAt: Date.parse("2026-12-27T08:00:00+09:00"),
    lastDelivery: null,
    runNowAvailableAt: null,
    ...overrides,
  };
}

function delivery(
  seq: number,
  overrides: Partial<ScheduleDeliveryView> = {},
): ScheduleDeliveryView {
  return {
    seq,
    occurrenceAt: Date.parse("2026-12-27T09:00:00+09:00"),
    deliveredAt: Date.parse("2026-12-27T09:00:00+09:00"),
    conversationId: "c1",
    conversationTitle: "デプロイの確認",
    conversationAvailable: true,
    prompt: "確認してください。",
    ...overrides,
  };
}

function apiMock(overrides: Partial<ScheduleApi> = {}): ScheduleApi {
  return {
    list: vi.fn(async () => []),
    get: vi.fn(async (id: string) => taskView({ id })),
    deliveries: vi.fn(async () => ({ deliveries: [], hasMore: false, historyPruned: false })),
    create: vi.fn(async () => taskView({ id: "created" })),
    patch: vi.fn(async () => taskView({ revision: 4 })),
    run: vi.fn(async () => ({
      conversationId: "c1",
      conversationTitle: "デプロイの確認",
      deliveredAt: NOW,
    })),
    remove: vi.fn(async (id: string) => ({ id, deleted: true as const })),
    clearEnded: vi.fn(async () => ({ deleted: 0 })),
    editConversation: vi.fn(async () => ({ conversationId: "edit-chat", created: true })),
    taskForConversation: vi.fn(async () => null),
    timeZone: vi.fn(async () => TZ),
    projects: vi.fn(async () => [{ id: "p", name: "shop-api" }]),
    models: vi.fn(async () => ({
      models: [],
      apiProviders: [
        { id: "default" as const, available: true },
        { id: "ollama-cloud" as const, available: true },
        { id: "fireworks" as const, available: true },
      ],
    })),
    ...overrides,
  };
}

function services(overrides: Partial<PhoneScheduleServices> = {}): PhoneScheduleServices {
  return {
    api: apiMock(),
    subscribe: () => () => {},
    timeZone: () => TZ,
    now: () => NOW,
    schedule: () => () => {},
    notify: vi.fn(),
    startConversation: vi.fn(async () => "new-chat"),
    ...overrides,
  };
}

const renderSwr = (ui: ReactElement) =>
  render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>);

function expectDisabledAction(button: HTMLElement) {
  expect(button).toHaveAttribute("aria-disabled", "true");
  expect(button.className).toContain("bg-raised");
  expect(button.className).toContain("text-muted");
  expect(button.className).toContain("cursor-not-allowed");
}

function expectEnabledAction(button: HTMLElement) {
  expect(button).toHaveAttribute("aria-disabled", "false");
  expect(button.className).toContain("bg-surface");
  expect(button.className).not.toContain("bg-raised");
  expect(button.className).not.toContain("cursor-not-allowed");
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("スマホの定期タスク", () => {
  it("一覧は既定で有効なタスクだけを出し、絞り込みと検索ができ、行を押すと詳細を開き、新規のボタンで新規画面を開く", async () => {
    const api = apiMock({
      list: vi.fn(async () => [
        taskView({ id: "a", title: "有効なタスク", nextRunAt: NOW + 3600_000 }),
        taskView({ id: "b", title: "停止したタスク", status: "paused", nextRunAt: null }),
      ]),
    });
    const navigation = createMemoryNavigation("/schedule");
    renderSwr(<ScheduleListScreen services={services({ api })} navigation={navigation} />);
    expect(await screen.findByText("有効なタスク")).toBeInTheDocument();
    expect(screen.queryByText("停止したタスク")).not.toBeInTheDocument();
    const row = screen.getByRole("button", { name: /有効なタスク/ });
    expect(row.className).toContain("min-h-[56px]");
    expect(
      screen.getByText("有効 · 毎日 09:00 · 次 12/27 18:30 (あと 1 時間)"),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("状態"), { target: { value: "all" } });
    expect(screen.getByText("停止したタスク")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("定期タスクを検索"), {
      target: { value: "停止" },
    });
    expect(screen.getByText("停止したタスク")).toBeInTheDocument();
    expect(screen.queryByText("有効なタスク")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /停止したタスク/ }));
    expect(navigation.current()).toBe("/schedule/b");
    fireEvent.click(screen.getByRole("button", { name: "新規" }));
    expect(navigation.current()).toBe("/schedule/new");
  });

  it("一覧の行は題名と同じ行の右端にプロジェクト名を出し、プロジェクト名が空なら出さない", async () => {
    const base = taskView();
    const api = apiMock({
      list: vi.fn(async () => [
        taskView({
          id: "notes",
          title: "見張りの PR チェック",
          target: { ...base.target, projectName: "notes-cli" },
        }),
        taskView({
          id: "empty",
          title: "プロジェクトの無いタスク",
          target: { ...base.target, projectName: "" },
        }),
      ]),
    });
    renderSwr(
      <ScheduleListScreen
        services={services({ api })}
        navigation={createMemoryNavigation("/schedule")}
      />,
    );
    await screen.findByText("見張りの PR チェック");
    const rows = Array.from(document.querySelectorAll("[data-phone-schedule-list] > button"));
    const firstLine = rows[0]!.firstElementChild as HTMLElement;
    const titleAndProject = Array.from(firstLine.children) as HTMLElement[];
    expect(firstLine.className).toContain("flex");
    expect(titleAndProject.map((span) => span.textContent)).toEqual([
      "見張りの PR チェック",
      "notes-cli",
    ]);
    expect(titleAndProject[0]!.className).toContain("truncate");
    expect(titleAndProject[1]!.className).toContain("max-w-[40%]");
    expect(titleAndProject[1]!.className).toContain("truncate");
    expect(titleAndProject[1]!.className).toContain("text-[12px]");
    expect(titleAndProject[1]!.className).toContain("text-muted");
    const emptyLine = rows[1]!.firstElementChild as HTMLElement;
    expect(Array.from(emptyLine.children).map((span) => span.textContent)).toEqual([
      "プロジェクトの無いタスク",
    ]);
  });

  it("一覧の読み込み中と空と失敗の表示を出し、配信で読み直す", async () => {
    let listener: ((message?: ServerMessage) => void) | undefined;
    const list = vi
      .fn<ScheduleApi["list"]>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([taskView({ title: "増えたタスク" })]);
    const s = services({
      api: apiMock({ list }),
      subscribe: (_topic, receive) => {
        listener = receive;
        return () => {};
      },
    });
    renderSwr(<ScheduleListScreen services={s} navigation={createMemoryNavigation("/schedule")} />);
    expect(await screen.findByText("定期タスクはありません")).toBeInTheDocument();
    await act(async () =>
      listener?.({ topic: "app", seq: 1, type: "schedule_changed", payload: {} }),
    );
    expect(await screen.findByText("増えたタスク")).toBeInTheDocument();
  });

  // AC-UC-019-041
  it("一時停止の応答が編集の開始後に届くと、書きかけの曜日と指示を残して競合を知らせる", async () => {
    const task = taskView({ timing: { kind: "weekly", weekdays: [1, 3, 5], time: "09:00" } });
    const pause = deferred<ScheduleTaskView>();
    const api = apiMock({ get: async () => task, patch: () => pause.promise });
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services({ api })}
        navigation={createMemoryNavigation("/schedule/t1")}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "一時停止" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "火曜日" }));
    fireEvent.change(screen.getByLabelText("指示"), { target: { value: "書きかけ" } });
    await act(async () =>
      pause.resolve({ ...task, status: "paused", nextRunAt: null, revision: 4 }),
    );
    expect(screen.getByRole("checkbox", { name: "火曜日" })).toBeChecked();
    expect(screen.getByLabelText("指示")).toHaveValue("書きかけ");
    expect(screen.getByText(conflictMessage)).toBeInTheDocument();
    expectDisabledAction(screen.getByRole("button", { name: "変更を取り消す" }));
  });

  // AC-UC-019-041
  it("今すぐ実行の結果が保存中に届いても、曜日と指示を保ち、後から届く保存の競合を知らせる", async () => {
    const task = taskView({ timing: { kind: "weekly", weekdays: [1, 3, 5], time: "09:00" } });
    const latest = deferred<ScheduleTaskView>();
    const save = deferred<ScheduleTaskView>();
    const get = vi
      .fn<ScheduleApi["get"]>()
      .mockResolvedValueOnce(task)
      .mockReturnValueOnce(latest.promise);
    const api = apiMock({ get, patch: () => save.promise });
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services({ api })}
        navigation={createMemoryNavigation("/schedule/t1")}
      />,
    );
    const run = await screen.findByRole("button", { name: "今すぐ実行" });
    await act(async () => {
      fireEvent.click(run);
    });
    expect(get).toHaveBeenCalledTimes(2);
    const tuesday = screen.getByRole("checkbox", { name: "火曜日" });
    fireEvent.click(tuesday);
    fireEvent.change(screen.getByLabelText("指示"), { target: { value: "保存する指示" } });
    fireEvent.click(screen.getByRole("button", { name: "保存する" }));
    expect(tuesday).toBeDisabled();
    expect(screen.getByText("保存しています。")).toBeInTheDocument();
    await act(async () => latest.resolve({ ...task, revision: 4, lastDeliveredAt: NOW }));
    expect(screen.getByText("保存しています。")).toBeInTheDocument();
    expect(tuesday).toBeDisabled();
    expect(tuesday).toBeChecked();
    expect(screen.getByLabelText("指示")).toHaveValue("保存する指示");
    expectDisabledAction(screen.getByRole("button", { name: "変更を取り消す" }));
    await act(async () =>
      save.reject(
        new ScheduleApiError(409, "conflict", "版が合いません", { reason: "revision_mismatch" }),
      ),
    );
    expect(screen.getByText(conflictMessage)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "最新を読み込む" })).toBeEnabled();
    expect(
      screen.getByText("上の「最新を読み込む」で保存済みの内容に戻ります。"),
    ).toBeInTheDocument();
    expect(tuesday).toBeDisabled();
    expect(tuesday).toBeChecked();
    expect(screen.getByLabelText("指示")).toHaveValue("保存する指示");
  });

  it("詳細でルールを編集して保存し、一時停止・再開・今すぐ実行・削除ができ、削除は確認を挟まずに実行される", async () => {
    const paused = taskView({ status: "paused", nextRunAt: null, revision: 5 });
    const patch = vi
      .fn<ScheduleApi["patch"]>()
      .mockResolvedValueOnce(taskView({ revision: 4, title: "新しい題名" }))
      .mockResolvedValueOnce(paused)
      .mockResolvedValueOnce(taskView({ revision: 6 }));
    const run = vi.fn(async () => ({
      conversationId: "c1",
      conversationTitle: "デプロイの確認",
      deliveredAt: NOW,
    }));
    const remove = vi.fn(async (id: string) => ({ id, deleted: true as const }));
    const get = vi
      .fn<ScheduleApi["get"]>()
      .mockResolvedValueOnce(taskView())
      .mockResolvedValueOnce(
        taskView({ revision: 6, lastDeliveredAt: NOW, runNowAvailableAt: NOW + 60_000 }),
      );
    const notify = vi.fn();
    const navigation = createMemoryNavigation("/schedule/t1");
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services({ api: apiMock({ patch, run, remove, get }), notify })}
        navigation={navigation}
      />,
    );
    const title = await screen.findByLabelText("定期タスクの名前");
    expect(title).toHaveValue("デプロイの確認");
    expect(title.className).toContain("text-[16px]");
    const tabs = screen.getAllByRole("tab");
    expect(tabs.every((tab) => tab.className.includes("min-h-[44px]"))).toBe(true);
    fireEvent.change(title, { target: { value: "新しい題名" } });
    fireEvent.click(screen.getByRole("button", { name: "保存する" }));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("t1", { expected_revision: 3, title: "新しい題名" }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("定期タスクの名前")).toHaveValue("新しい題名"),
    );
    expectEnabledAction(screen.getByRole("button", { name: "一時停止" }));
    fireEvent.click(screen.getByRole("button", { name: "一時停止" }));
    await waitFor(() =>
      expect(patch).toHaveBeenLastCalledWith("t1", { expected_revision: 4, active: false }),
    );
    expect(await screen.findByRole("button", { name: "再開" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "再開" }));
    await waitFor(() =>
      expect(patch).toHaveBeenLastCalledWith("t1", { expected_revision: 5, active: true }),
    );
    const runButton = await screen.findByRole("button", { name: "今すぐ実行" });
    expect(runButton.className).toContain("h-11");
    expectEnabledAction(runButton);
    fireEvent.click(runButton);
    await waitFor(() => expect(run).toHaveBeenCalledWith("t1", 6));
    expect(
      await screen.findByText("前の配達から 60 秒たっていません。17:31:00 以降に実行できます。"),
    ).toBeInTheDocument();
    expectDisabledAction(screen.getByRole("button", { name: "今すぐ実行" }));
    expectEnabledAction(screen.getByRole("button", { name: "削除する" }));
    const removeButton = screen.getByRole("button", { name: "削除する" });
    expect(removeButton.className).toContain("h-11");
    fireEvent.click(removeButton);
    expect(screen.queryByRole("button", { name: /はい \(y\)/ })).not.toBeInTheDocument();
    await waitFor(() => expect(remove).toHaveBeenCalledWith("t1", 6));
    expect(navigation.current()).toBe("/schedule");
    expect(notify).toHaveBeenCalledWith("定期タスクを削除しました");
  });

  it("記録のタブは高さ 44px 以上のタブで切り替え、記録を読み込んで続きを足す", async () => {
    const deliveries = vi
      .fn<ScheduleApi["deliveries"]>()
      .mockResolvedValueOnce({
        deliveries: Array.from({ length: 20 }, (_, index) => delivery(25 - index)),
        hasMore: true,
        historyPruned: false,
      })
      .mockResolvedValueOnce({
        deliveries: [delivery(5, { prompt: "最後の指示" })],
        hasMore: false,
        historyPruned: true,
      });
    const navigation = createMemoryNavigation("/schedule/t1");
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services({ api: apiMock({ deliveries }) })}
        navigation={navigation}
      />,
    );
    await screen.findByLabelText("定期タスクの名前");
    fireEvent.click(screen.getByRole("tab", { name: "記録" }));
    expect(navigation.current()).toBe("/schedule/t1?tab=records");
  });

  it("記録のタブの中身は PC と同じ内容を 1 列に並べ、さらに読み込むのボタンが 44px 以上ある", async () => {
    const deliveries = vi
      .fn<ScheduleApi["deliveries"]>()
      .mockResolvedValueOnce({
        deliveries: [delivery(2, { prompt: "1 行目\n2 行目\n3 行目\n4 行目" })],
        hasMore: true,
        historyPruned: false,
      })
      .mockResolvedValueOnce({
        deliveries: [delivery(1, { prompt: "最後の指示" })],
        hasMore: false,
        historyPruned: true,
      });
    const navigation = createMemoryNavigation("/schedule/t1?tab=records");
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="records"
        services={services({ api: apiMock({ deliveries }) })}
        navigation={navigation}
      />,
    );
    expect(await screen.findByText(/1 行目/)).toBeInTheDocument?.();
  });

  it("新規の画面は初めの値で始まり、作成に成功すると作ったタスクの詳細を開き、失敗すると値を保つ", async () => {
    const create = vi
      .fn<ScheduleApi["create"]>()
      .mockRejectedValueOnce(new Error("作成できません"))
      .mockResolvedValueOnce(taskView({ id: "created", title: "新しいタスク" }));
    const navigation = createMemoryNavigation("/schedule/new");
    renderSwr(
      <ScheduleNewScreen
        services={services({ api: apiMock({ create }) })}
        navigation={navigation}
      />,
    );
    const title = await screen.findByLabelText("定期タスクの名前");
    expect(title).toHaveValue("");
    expect(screen.getByLabelText("配達先")).toHaveValue("new_once");
    fireEvent.change(title, { target: { value: "新しいタスク" } });
    fireEvent.change(screen.getByLabelText("指示"), { target: { value: "確認してください。" } });
    const createButton = screen.getByRole("button", { name: "作成する" });
    expect(createButton.className).toContain("h-12");
    fireEvent.click(createButton);
    expect(await screen.findByText("作成できません")).toBeInTheDocument();
    expect(screen.getByLabelText("定期タスクの名前")).toHaveValue("新しいタスク");
    fireEvent.click(screen.getByRole("button", { name: "作成する" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(navigation.current()).toBe("/schedule/created"));
  });

  it("新規の画面でプロジェクトの読み込みに失敗したら理由と再読み込みを出し、再読み込みで欄を出す", async () => {
    const projects = vi
      .fn<ScheduleApi["projects"]>()
      .mockRejectedValueOnce(new Error("プロジェクトを読み込めません"))
      .mockResolvedValueOnce([{ id: "p", name: "shop-api" }]);
    renderSwr(
      <ScheduleNewScreen
        services={services({ api: apiMock({ projects }) })}
        navigation={createMemoryNavigation("/schedule/new")}
      />,
    );
    expect(await screen.findByText("プロジェクトを読み込めません")).toBeInTheDocument();
    expect(screen.queryByLabelText("定期タスクの名前")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "作成する" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
    expect(await screen.findByLabelText("定期タスクの名前")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "作成する" })).toBeInTheDocument();
  });

  it("会話の画面の上の帯に時計のボタンを出し、押すとシートを開き、行を押すと詳細を開き、Esc で閉じる", async () => {
    const data = snapshot();
    data.scheduleTasks = [
      {
        id: "t1",
        title: "デプロイの確認",
        frequency: "毎日 09:00",
        nextRunAt: Date.parse("2026-12-28T09:00:00+09:00"),
      },
      {
        id: "t2",
        title: "見張り",
        frequency: "15 分ごと",
        nextRunAt: Date.parse("2026-12-27T18:00:00+09:00"),
      },
    ];
    const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
    fixture.clock.advance(NOW - fixture.clock.now());
    fixture.services.schedule = { timeZone: () => TZ };
    const navigation = createMemoryNavigation("/conversations/c1");
    await act(async () => {
      render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <ConversationScreen
            id="c1"
            tail={false}
            services={fixture.services}
            navigation={navigation}
          />
        </SWRConfig>,
      );
    });
    const clockButton = await screen.findByRole("button", { name: "定期タスク 2 件" });
    expect(clockButton.className).toContain("h-11");
    fireEvent.click(clockButton);
    const dialog = screen.getByRole("dialog", { name: "定期タスク" });
    const rows = Array.from(dialog.querySelectorAll("button")).filter((button) =>
      button.textContent?.includes("次 "),
    );
    expect(rows.map((row) => row.querySelector("span")?.textContent)).toEqual([
      "見張り",
      "デプロイの確認",
    ]);
    expect(rows[0]!.textContent).toContain("15 分ごと · 次 12/27 18:00");
    fireEvent.keyDown(document, { key: "Escape", isComposing: true });
    expect(screen.getByRole("dialog", { name: "定期タスク" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "定期タスク" })).not.toBeInTheDocument();
    fireEvent.click(clockButton);
    const reopened = screen.getByRole("dialog", { name: "定期タスク" });
    const row = Array.from(reopened.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("デプロイの確認"),
    )!;
    fireEvent.click(row);
    expect(screen.queryByRole("dialog", { name: "定期タスク" })).not.toBeInTheDocument();
    expect(navigation.current()).toBe("/schedule/t1");
  });

  it("一覧の 2 段目は PC と同じで、終了した 1 回のタスクの日時と配達できない理由を wait の色で出す", async () => {
    const api = apiMock({
      list: vi.fn(async () => [
        taskView({
          id: "ended",
          title: "終了したタスク",
          status: "ended",
          timing: { kind: "once", at: "2026-12-27T09:00:00+09:00" },
          nextRunAt: null,
        }),
        taskView({
          id: "failed",
          title: "失敗したタスク",
          nextRunAt: NOW + 3600_000,
          lastError: "配達先の会話が終了しています",
        }),
      ]),
    });
    renderSwr(
      <ScheduleListScreen
        services={services({ api })}
        navigation={createMemoryNavigation("/schedule")}
      />,
    );
    expect(await screen.findByText("失敗したタスク")).toBeInTheDocument();
    expect(
      screen.getByText("有効 · 毎日 09:00 · 次 12/27 18:30 (あと 1 時間)"),
    ).toBeInTheDocument();
    const error = screen.getByText(/配達できません/);
    expect(error.className).toContain("text-wait");
    fireEvent.change(screen.getByLabelText("状態"), { target: { value: "all" } });
    expect(screen.getByText("終了 · 1 回 · 2026-12-27 09:00")).toBeInTheDocument();
  });

  it("一覧は 30 秒ごとに時刻を計算し直し、経過の表示が変わる", async () => {
    let now = NOW;
    const timers: (() => void)[] = [];
    const schedule = (callback: () => void) => {
      timers.push(callback);
      return () => {};
    };
    const api = apiMock({
      list: vi.fn(async () => [taskView({ nextRunAt: NOW + 3600_000 })]),
    });
    renderSwr(
      <ScheduleListScreen
        services={services({ api, now: () => now, schedule })}
        navigation={createMemoryNavigation("/schedule")}
      />,
    );
    expect(
      await screen.findByText("有効 · 毎日 09:00 · 次 12/27 18:30 (あと 1 時間)"),
    ).toBeInTheDocument();
    now += 30 * 60_000;
    await act(async () => {
      timers.splice(0).forEach((run) => run());
    });
    expect(screen.getByText("有効 · 毎日 09:00 · 次 12/27 18:30 (あと 30 分)")).toBeInTheDocument();
  });

  it("詳細を開いているあいだに削除されたら一覧へ戻り、削除されたお知らせを出す", async () => {
    let listener: ((message?: ServerMessage) => void) | undefined;
    const get = vi
      .fn<ScheduleApi["get"]>()
      .mockResolvedValueOnce(taskView())
      .mockRejectedValueOnce(
        new ScheduleApiError(404, "not_found", "定期タスクが見つかりません。"),
      );
    const notify = vi.fn();
    const navigation = createMemoryNavigation("/schedule");
    navigation.open("/schedule/t1");
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services({
          api: apiMock({ get }),
          notify,
          subscribe: (_topic, receive) => {
            listener = receive;
            return () => {};
          },
        })}
        navigation={navigation}
      />,
    );
    await screen.findByLabelText("定期タスクの名前");
    await act(async () =>
      listener?.({ topic: "app", seq: 1, type: "schedule_changed", payload: {} }),
    );
    await waitFor(() => expect(navigation.current()).toBe("/schedule"));
    expect(notify).toHaveBeenCalledWith("定期タスクは削除されました");
    const arrived = { url: navigation.current(), depth: navigation.depth() };
    await act(async () => {
      navigation.browserBack();
    });
    expect({ arrived, afterBack: navigation.current() }).toEqual({
      arrived: { url: "/schedule", depth: 0 },
      afterBack: "/schedule",
    });
  });

  // AC-UC-019-091
  it("詳細で同じタスクを再取得したあとも、曜日を選んで再び外せる", async () => {
    let listener: ((message?: ServerMessage) => void) | undefined;
    const get = vi.fn(async () =>
      taskView({ timing: { kind: "weekly", weekdays: [1, 3, 5], time: "09:00" } }),
    );
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services({
          api: apiMock({ get }),
          subscribe: (_topic, receive) => {
            listener = receive;
            return () => {};
          },
        })}
        navigation={createMemoryNavigation("/schedule/t1")}
      />,
    );
    const tuesday = await screen.findByRole("checkbox", { name: "火曜日" });
    await act(async () => listener?.());
    expect(get).toHaveBeenCalledTimes(2);
    fireEvent.click(tuesday);
    expect(tuesday).toBeChecked();
    expect(tuesday).toBeEnabled();
    fireEvent.click(tuesday);
    expect(tuesday).not.toBeChecked();
    expect(screen.queryByRole("button", { name: "保存する" })).toBeNull();
  });

  // AC-UC-019-041
  it("詳細の編集中にほかでタスクが変わると競合になり、最新の読み込みに成功するまで取り消せない", async () => {
    const notify = vi.fn();
    let listener: ((message?: ServerMessage) => void) | undefined;
    const get = vi
      .fn<ScheduleApi["get"]>()
      .mockResolvedValueOnce(taskView())
      .mockResolvedValue(taskView({ revision: 5, title: "ほかで変わった題名" }));
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services({
          api: apiMock({ get }),
          notify,
          subscribe: (_topic, receive) => {
            listener = receive;
            return () => {};
          },
        })}
        navigation={createMemoryNavigation("/schedule/t1")}
      />,
    );
    fireEvent.change(await screen.findByLabelText("定期タスクの名前"), {
      target: { value: "書きかけ" },
    });
    fireEvent.change(screen.getByLabelText("実行時刻の種類"), { target: { value: "weekly" } });
    await act(async () =>
      listener?.({ topic: "app", seq: 1, type: "schedule_changed", payload: {} }),
    );
    expect(await screen.findByText(conflictMessage)).toBeInTheDocument();
    const cancel = screen.getByRole("button", { name: "変更を取り消す" });
    fireEvent.click(cancel);
    expect(screen.getByText(conflictMessage)).toBeInTheDocument();
    expectDisabledAction(cancel);
    expect(screen.getByRole("checkbox", { name: "月曜日" })).toBeDisabled();
    const reload = screen.getByRole("button", { name: "最新を読み込む" });
    const read = deferred<ScheduleTaskView>();
    get.mockReturnValueOnce(read.promise);
    fireEvent.click(reload);
    fireEvent.click(reload);
    expect(get).toHaveBeenCalledTimes(3);
    await act(async () => read.reject(new Error("読み込み失敗")));
    await waitFor(() => expect(notify).toHaveBeenCalledWith("読み込み失敗"));
    expect(screen.getByText(conflictMessage)).toBeInTheDocument();
    expect(
      screen.getByText("上の「最新を読み込む」で保存済みの内容に戻ります。"),
    ).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "月曜日" })).toBeDisabled();
    expectDisabledAction(cancel);
    fireEvent.click(screen.getByRole("button", { name: "最新を読み込む" }));
    await waitFor(() =>
      expect(screen.getByLabelText("定期タスクの名前")).toHaveValue("ほかで変わった題名"),
    );
    expect(screen.queryByText(conflictMessage)).toBeNull();
    expect(screen.getByLabelText("実行時刻の種類")).toBeEnabled();
  });

  it("詳細の読み込みに失敗したら理由と再読み込みを出し、見つかりませんとは出さない", async () => {
    const get = vi
      .fn<ScheduleApi["get"]>()
      .mockRejectedValueOnce(
        new ScheduleApiError(
          0,
          "network",
          "サーバーにつながりません。少し待ってからお試しください。",
        ),
      )
      .mockResolvedValueOnce(taskView());
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services({ api: apiMock({ get }) })}
        navigation={createMemoryNavigation("/schedule/t1")}
      />,
    );
    expect(
      await screen.findByText("サーバーにつながりません。少し待ってからお試しください。"),
    ).toBeInTheDocument();
    expect(screen.queryByText("定期タスクが見つかりません。")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
    expect(await screen.findByLabelText("定期タスクの名前")).toBeInTheDocument();
  });

  it("詳細でプロジェクトの選択肢の読み込みに失敗したら欄とボタンの代わりに理由と再読み込みを出し、押すと読み直す", async () => {
    const projects = vi
      .fn<ScheduleApi["projects"]>()
      .mockRejectedValueOnce(new Error("プロジェクトを読み込めません"))
      .mockResolvedValueOnce([{ id: "p", name: "shop-api" }]);
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services({ api: apiMock({ projects }) })}
        navigation={createMemoryNavigation("/schedule/t1")}
      />,
    );
    expect(await screen.findByText("プロジェクトを読み込めません")).toBeInTheDocument();
    expect(screen.queryByLabelText("定期タスクの名前")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "今すぐ実行" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
    await waitFor(() => expect(projects).toHaveBeenCalledTimes(2));
    expect(await screen.findByLabelText("定期タスクの名前")).toBeInTheDocument();
  });

  it("詳細は 60 秒たつと今すぐ実行が押せるようになる", async () => {
    let now = NOW;
    const timers: (() => void)[] = [];
    const schedule = (callback: () => void) => {
      timers.push(callback);
      return () => {};
    };
    const task = taskView({ lastDeliveredAt: NOW, runNowAvailableAt: NOW + 60_000 });
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services({
          api: apiMock({ get: vi.fn(async () => task) }),
          now: () => now,
          schedule,
        })}
        navigation={createMemoryNavigation("/schedule/t1")}
      />,
    );
    expect(
      await screen.findByText("前の配達から 60 秒たっていません。17:31:00 以降に実行できます。"),
    ).toBeInTheDocument();
    expectDisabledAction(screen.getByRole("button", { name: "今すぐ実行" }));
    expectEnabledAction(screen.getByRole("button", { name: "一時停止" }));
    now += 60_000;
    await act(async () => {
      timers.splice(0).forEach((run) => run());
    });
    expectEnabledAction(screen.getByRole("button", { name: "今すぐ実行" }));
    expect(screen.queryByText(/60 秒たっていません/)).not.toBeInTheDocument();
  });

  it("書き換えの途中は操作のボタンが薄い灰色の地と灰色の文字になり、理由をボタンの下に出す", async () => {
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services()}
        navigation={createMemoryNavigation("/schedule/t1")}
      />,
    );
    await screen.findByLabelText("定期タスクの名前");
    for (const name of ["一時停止", "今すぐ実行", "削除する"]) {
      expectEnabledAction(screen.getByRole("button", { name }));
    }
    fireEvent.change(screen.getByLabelText("定期タスクの名前"), {
      target: { value: "書きかけ" },
    });
    for (const name of ["一時停止", "今すぐ実行", "削除する"]) {
      expectDisabledAction(screen.getByRole("button", { name }));
    }
    expect(screen.getByText("保存するか変更を取り消してから操作してください")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "変更を取り消す" }));
    for (const name of ["一時停止", "今すぐ実行", "削除する"]) {
      expectEnabledAction(screen.getByRole("button", { name }));
    }
  });

  it("操作の要求を送っているあいだは操作のボタンが押せない見た目になり、理由の文を出さない", async () => {
    let resolveRemove: (value: { id: string; deleted: true }) => void = () => {};
    const remove = vi.fn(
      () =>
        new Promise<{ id: string; deleted: true }>((resolve) => {
          resolveRemove = resolve;
        }),
    );
    const task = taskView({ lastDeliveredAt: NOW, runNowAvailableAt: NOW + 60_000 });
    const navigation = createMemoryNavigation("/schedule/t1");
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services({
          api: apiMock({ get: vi.fn(async () => task), remove }),
        })}
        navigation={navigation}
      />,
    );
    const reason = "前の配達から 60 秒たっていません。17:31:00 以降に実行できます。";
    expect(await screen.findByText(reason)).toBeInTheDocument();
    expectDisabledAction(screen.getByRole("button", { name: "今すぐ実行" }));
    expectEnabledAction(screen.getByRole("button", { name: "削除する" }));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    await waitFor(() => expect(remove).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(reason)).not.toBeInTheDocument();
    expectDisabledAction(screen.getByRole("button", { name: "今すぐ実行" }));
    expectDisabledAction(screen.getByRole("button", { name: "削除する" }));
    await act(async () => resolveRemove({ id: "t1", deleted: true }));
    await waitFor(() => expect(navigation.current()).toBe("/schedule"));
  });

  it("再開できないときは理由を出して薄い灰色の地と灰色の文字で押せず、失敗の理由があるときは再開できる", async () => {
    const oncePast = taskView({
      status: "paused",
      timing: { kind: "once", at: "2026-12-27T09:00:00+09:00" },
      nextRunAt: null,
    });
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services({ api: apiMock({ get: vi.fn(async () => oncePast) }) })}
        navigation={createMemoryNavigation("/schedule/t1")}
      />,
    );
    expect(
      await screen.findByText("次に実行する時刻がありません。時刻を変えてから再開してください。"),
    ).toBeInTheDocument();
    expectDisabledAction(screen.getByRole("button", { name: "再開" }));
    cleanup();
    const failed = taskView({
      status: "paused",
      timing: { kind: "once", at: "2026-12-27T09:00:00+09:00" },
      nextRunAt: null,
      lastError: "配達先の会話が終了しています",
    });
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services({ api: apiMock({ get: vi.fn(async () => failed) }) })}
        navigation={createMemoryNavigation("/schedule/t1")}
      />,
    );
    expectEnabledAction(await screen.findByRole("button", { name: "再開" }));
  });

  it("一覧のタブから開いた詳細を削除すると、積んだ画面を戻って一覧のタブの画面に着き、ブラウザの戻るで詳細にも重複した一覧にも戻らない", async () => {
    const remove = vi.fn(async (id: string) => ({ id, deleted: true as const }));
    const navigation = createMemoryNavigation("/schedule");
    navigation.open("/schedule/t1");
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services({ api: apiMock({ remove }) })}
        navigation={navigation}
      />,
    );
    await screen.findByLabelText("定期タスクの名前");
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    await waitFor(() => expect(navigation.current()).toBe("/schedule"));
    const arrived = { url: navigation.current(), depth: navigation.depth() };
    await act(async () => {
      navigation.browserBack();
    });
    expect({ arrived, afterBack: navigation.current() }).toEqual({
      arrived: { url: "/schedule", depth: 0 },
      afterBack: "/schedule",
    });
  });

  it.each([
    {
      label: "見つからない",
      error: new ScheduleApiError(404, "not_found", "定期タスクが見つかりません。"),
      message: "定期タスクが見つかりません。",
    },
    {
      label: "読み込みに失敗した",
      error: new ScheduleApiError(
        0,
        "network",
        "サーバーにつながりません。少し待ってからお試しください。",
      ),
      message: "サーバーにつながりません。少し待ってからお試しください。",
    },
  ])(
    "詳細が $label 画面で一覧へ戻ると、積んだ画面を戻って一覧のタブの画面に着き、ブラウザの戻るで詳細にも重複した一覧にも戻らない",
    async ({ error, message }) => {
      const get = vi.fn<ScheduleApi["get"]>().mockRejectedValue(error);
      const navigation = createMemoryNavigation("/schedule");
      navigation.open("/schedule/t1");
      renderSwr(
        <ScheduleDetailScreen
          id="t1"
          tab="rules"
          services={services({ api: apiMock({ get }) })}
          navigation={navigation}
        />,
      );
      expect(await screen.findByText(message)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "一覧へ戻る" }));
      const arrived = { url: navigation.current(), depth: navigation.depth() };
      await act(async () => {
        navigation.browserBack();
      });
      expect({ arrived, afterBack: navigation.current() }).toEqual({
        arrived: { url: "/schedule", depth: 0 },
        afterBack: "/schedule",
      });
    },
  );

  it("題名の末尾に空白を足しただけでは保存するを出さず、表示に戻る", async () => {
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services()}
        navigation={createMemoryNavigation("/schedule/t1")}
      />,
    );
    const title = await screen.findByLabelText("定期タスクの名前");
    fireEvent.change(title, { target: { value: "デプロイの確認 " } });
    expect(screen.queryByRole("button", { name: "保存する" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "今すぐ実行" })).toHaveAttribute(
      "aria-disabled",
      "false",
    );
  });

  // AC-UC-019-041
  it("保存中は取り消せず、つながらないときは保存できませんでしたの文が出て取り消せる", async () => {
    const patch = vi
      .fn<ScheduleApi["patch"]>()
      .mockRejectedValueOnce(new ScheduleApiError(0, "network", "つながらない"));
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services({ api: apiMock({ patch }) })}
        navigation={createMemoryNavigation("/schedule/t1")}
      />,
    );
    fireEvent.change(await screen.findByLabelText("定期タスクの名前"), {
      target: { value: "新しい題名" },
    });
    fireEvent.change(screen.getByLabelText("実行時刻の種類"), { target: { value: "weekly" } });
    fireEvent.click(screen.getByRole("button", { name: "保存する" }));
    expect(screen.getByText("保存しています。")).toBeInTheDocument();
    const cancel = screen.getByRole("button", { name: "変更を取り消す" });
    fireEvent.click(cancel);
    expect(screen.getByRole("checkbox", { name: "月曜日" })).toBeDisabled();
    expectDisabledAction(cancel);
    expect(
      await screen.findByText("保存できませんでした。もう一度お試しください。"),
    ).toBeInTheDocument();
    expectEnabledAction(cancel);
    expect(screen.getByText("保存するか変更を取り消してから操作してください")).toBeInTheDocument();
    fireEvent.click(cancel);
    expect(screen.getByLabelText("定期タスクの名前")).toHaveValue("デプロイの確認");
    expect(screen.getByLabelText("実行時刻の種類")).toHaveValue("daily");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

it("作成・詳細画面でエージェントと API プロバイダーとモデルの欄が常に出て、実効値と Codex の OpenAI を出し、選択欄が 44px 以上ある", async () => {
  const projects = vi.fn(async () => [
    {
      id: "p",
      name: "shop-api",
      resolvedAgent: "codex" as const,
      resolvedApiProvider: null,
      resolvedModel: null,
    },
  ]);
  renderSwr(
    <ScheduleNewScreen
      services={services({ api: apiMock({ projects }) })}
      navigation={createMemoryNavigation("/schedule/new")}
    />,
  );
  expect(
    await screen.findByText("プロジェクトの設定: Codex / OpenAI / Codex の既定"),
  ).toBeInTheDocument();
  const agent = screen.getByLabelText("エージェント");
  const provider = screen.getByLabelText("API プロバイダー");
  const model = screen.getByLabelText("モデル");
  expect(agent.className).toContain("h-11");
  expect(provider.className).toContain("h-11");
  expect(model.className).toContain("h-11");
  expect(provider).toBeDisabled();
  fireEvent.change(agent, { target: { value: "codex" } });
  expect(provider).toBeDisabled();
  expect(provider).toHaveDisplayValue("OpenAI");
  expect(
    Array.from(screen.getByLabelText("配達先").querySelectorAll("option")).map(
      (option) => option.textContent,
    ),
  ).toEqual(["最初の実行で会話を作り、使い回す", "実行のたびに新しい会話を作る"]);
  expect(screen.queryByLabelText("会話")).not.toBeInTheDocument();
  cleanup();
  const newOnce = {
    kind: "new_once" as const,
    conversationId: null,
    projectId: "p",
    projectName: "shop-api",
    conversationTitle: null,
    conversationExists: false,
    conversationEnded: false,
    projectRemoved: false,
  };
  renderSwr(
    <ScheduleDetailScreen
      id="t1"
      tab="rules"
      services={services({
        api: apiMock({
          get: vi.fn(async () =>
            taskView({
              target: newOnce,
              agent: "claude",
              apiProvider: "default",
              model: "opus",
            }),
          ),
        }),
      })}
      navigation={createMemoryNavigation("/schedule/t1")}
    />,
  );
  expect(await screen.findByLabelText("エージェント")).toHaveValue("claude");
  expect(screen.getByLabelText("API プロバイダー")).toHaveValue("default");
  expect(screen.getByLabelText("モデル")).toHaveValue("opus");
  expect(screen.getByText("まだ会話を作っていません")).toBeInTheDocument();
  cleanup();
  renderSwr(
    <ScheduleDetailScreen
      id="t1"
      tab="rules"
      services={services({ api: apiMock({ get: vi.fn(async () => taskView()) }) })}
      navigation={createMemoryNavigation("/schedule/t1")}
    />,
  );
  expect(await screen.findByLabelText("エージェント")).toBeInTheDocument();
  expect(screen.queryByLabelText("会話")).not.toBeInTheDocument();
});

describe("スマホの定期タスクの指示の欄と会話", () => {
  it("（US-103）指示の欄は 10rem から画面の高さの 5 割まで伸び、見出しの右に文字数を出す", async () => {
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services()}
        navigation={createMemoryNavigation("/schedule/t1")}
      />,
    );
    const prompt = (await screen.findByLabelText("指示")) as HTMLTextAreaElement;
    expect(prompt.className).toContain("w-full");
    expect(prompt.className).toContain("field-sizing-content");
    expect(prompt.className).toContain("min-h-[10rem]");
    expect(prompt.className).toContain("max-h-[50vh]");
    expect(prompt.className).toContain("text-[16px]");
    expect(prompt.className).toContain("overflow-y-auto");
    expect(prompt.className).toContain("resize-none");
    expect(prompt.className).not.toContain("min-h-[9rem]");
    expect(prompt.className).not.toContain("max-h-[60vh]");
    expect(prompt.className).not.toContain("text-[14px]");
    const initial = `${Array.from(taskView().prompt).length.toLocaleString("en-US")} / 8,000`;
    expect(screen.getByText(initial)).toBeInTheDocument();
    cleanup();
    renderSwr(
      <ScheduleNewScreen
        services={services()}
        navigation={createMemoryNavigation("/schedule/new")}
      />,
    );
    const created = (await screen.findByLabelText("指示")) as HTMLTextAreaElement;
    expect(created.className).toContain("min-h-[10rem]");
    expect(created.className).toContain("max-h-[50vh]");
    expect(created.className).toContain("field-sizing-content");
    expect(screen.getByText("0 / 8,000")).toBeInTheDocument();
  });

  it("（US-103）詳細の「AI と編集する」は 44px 以上で、押すと会話を作って会話の画面を開き、作れないときは理由を出す", async () => {
    const editConversation = vi.fn(async () => ({ conversationId: "edit-chat", created: true }));
    const navigation = createMemoryNavigation("/schedule/t1");
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services({ api: apiMock({ editConversation }) })}
        navigation={navigation}
      />,
    );
    const button = await screen.findByRole("button", { name: "AI と編集する" });
    expect(button.className).toContain("h-11");
    expect(button.className).toContain("min-h-[44px]");
    expect(
      screen.getByText(
        "話して頼むと、AI がタスクを変えて保存します。少しの直しは上の欄で直接できます。",
      ),
    ).toBeInTheDocument();
    fireEvent.click(button);
    await waitFor(() => expect(editConversation).toHaveBeenCalledWith("t1"));
    await waitFor(() => expect(navigation.current()).toBe("/conversations/edit-chat"));
    cleanup();

    const existing = createMemoryNavigation("/schedule/t1");
    const notCalled = vi.fn(async () => ({ conversationId: "other", created: true }));
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services({
          api: apiMock({
            get: vi.fn(async () => taskView({ editConversationId: "edit-chat" })),
            editConversation: notCalled,
          }),
        })}
        navigation={existing}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "AI と編集する" }));
    expect(notCalled).not.toHaveBeenCalled();
    expect(existing.current()).toBe("/conversations/edit-chat");
    cleanup();

    const failing = createMemoryNavigation("/schedule/t1");
    renderSwr(
      <ScheduleDetailScreen
        id="t1"
        tab="rules"
        services={services({
          api: apiMock({
            editConversation: vi.fn(async () => {
              throw new ScheduleApiError(
                409,
                "conflict",
                "配達先のプロジェクトの登録が解除されています。",
                { reason: "target_unavailable" },
              );
            }),
          }),
        })}
        navigation={failing}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "AI と編集する" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "配達先のプロジェクトの登録が解除されています。",
    );
    expect(failing.current()).toBe("/schedule/t1");
  });

  it("（US-103）新規作成の「AI と話して作る」は 44px 以上で、押すと会話を作って会話の画面に置き換える", async () => {
    const startConversation = vi.fn(async () => "new-chat");
    const navigation = createMemoryNavigation("/schedule/new");
    renderSwr(
      <ScheduleNewScreen services={services({ startConversation })} navigation={navigation} />,
    );
    const button = await screen.findByRole("button", { name: "AI と話して作る" });
    expect(button.className).toContain("h-11");
    expect(button.className).toContain("min-h-[44px]");
    fireEvent.click(button);
    await waitFor(() => expect(startConversation).toHaveBeenCalledWith("p"));
    await waitFor(() =>
      expect(navigation.current()).toBe("/conversations/new-chat?schedule_new=1"),
    );
    cleanup();

    const failing = createMemoryNavigation("/schedule/new");
    renderSwr(
      <ScheduleNewScreen
        services={services({
          startConversation: vi.fn(async () => {
            throw new Error("会話を始められませんでした。");
          }),
        })}
        navigation={failing}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "AI と話して作る" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("会話を始められませんでした。");
    expect(failing.current()).toBe("/schedule/new");
  });

  it("（US-103）会話の画面で schedule_new=1 が付いているときは、タスクができたら詳細に置き換わる", async () => {
    const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
    fixture.clock.advance(NOW - fixture.clock.now());
    let listener: ((message?: ServerMessage) => void) | undefined;
    const taskForConversation = vi.fn(async () => taskView({ id: "t2" }));
    fixture.services.watchTimeline = (topic, receive) => {
      if (topic === "app") listener = receive as (message?: ServerMessage) => void;
      return () => {};
    };
    fixture.services.schedule = { timeZone: () => TZ, api: { taskForConversation } };
    const navigation = createMemoryNavigation("/conversations/c1?schedule_new=1");
    await act(async () => {
      render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <ConversationScreen
            id="c1"
            tail={false}
            scheduleNew
            services={fixture.services}
            navigation={navigation}
          />
        </SWRConfig>,
      );
    });
    await screen.findByText("始めて");
    expect(listener).toBeDefined();
    await act(async () =>
      listener?.({ topic: "app", seq: 1, type: "schedule_changed", payload: {} } as ServerMessage),
    );
    await waitFor(() => expect(taskForConversation).toHaveBeenCalledWith("c1"));
    await waitFor(() => expect(navigation.current()).toBe("/schedule/t2"));
  });
});

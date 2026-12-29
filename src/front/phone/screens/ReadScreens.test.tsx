import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { LifecycleFeed } from "../../components/lifecycle/use-lifecycle";
import type { ProgressResponse } from "../../../shared/progress/schema";
import { appServices, openPhone } from "../app.test-support";
import { conversationFixture, snapshot, userMessage } from "../phone.test-support";
import type { ConversationStore } from "../../lib/conversation/conversation-store";

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => cleanup());

const task = (
  id: string,
  parent: string | null,
  title: string,
  status: "completed" | "in_progress" | "pending" | "blocked",
  firstInProgressAt: number | null = null,
  lastCompletedAt: number | null = null,
  workTimeMs: number | null = null,
  growingSince: number | null = null,
) => ({
  id,
  parent,
  title,
  status,
  weight: 1,
  completed: status === "completed" ? 1 : status === "pending" ? 0 : 0.5,
  units: "",
  firstInProgressAt,
  lastCompletedAt,
  workTimeMs,
  growingSince,
});

it("（US-081）会話の「…」からタイムラインを開くと、既定のタスクの木を状態・題名・進み具合の行で読める", async () => {
  const progress: ProgressResponse = {
    conversationId: "c1",
    activity: null,
    readError: null,
    timeline: {
      defaultTreeId: "root",
      trees: [
        {
          id: "root",
          title: "予約の期限",
          status: "in_progress",
          completed: 0.5,
          parts: { pending: 0, in_progress: 1, completed: 1, blocked: 0 },
          leaves: { pending: 0, in_progress: 1, completed: 1, blocked: 0, total: 2 },
          startedAt: null,
        },
        {
          id: "later",
          title: "後の木",
          status: "in_progress",
          completed: 0.5,
          parts: { pending: 0, in_progress: 1, completed: 0, blocked: 0 },
          leaves: { pending: 0, in_progress: 1, completed: 0, blocked: 0, total: 1 },
          startedAt: null,
        },
      ],
      tasks: [
        task("later", null, "後の木", "in_progress"),
        task("root", null, "予約の期限", "in_progress"),
        task("plan", "root", "計画を立てる", "completed"),
        task("build", "root", "期限を実装する", "in_progress"),
      ],
      history: [],
      recap: null,
      reports: [],
      comments: [],
      unresolvedComments: [],
    },
  };
  const { services } = appServices("/conversations/c1");
  let current = progress;
  const progressApi = vi.fn(async () => current);
  services.conversations.progress = progressApi;
  let receive: Parameters<LifecycleFeed>[1] = () => {};
  const unsubscribe = vi.fn();
  services.watchTimeline = vi.fn((_topic, listener) => {
    receive = listener;
    return unsubscribe;
  });
  await openPhone(services);

  fireEvent.click(await screen.findByRole("button", { name: "この会話" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "タイムライン" }));
  });

  expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual([
    "◐予約の期限進行中50.00%",
    "●計画を立てる完了100.00%",
    "◐期限を実装する進行中50.00%",
  ]);
  expect(services.watchTimeline).toHaveBeenCalledWith(
    "conversation:c1",
    expect.any(Function),
    undefined,
  );
  current = { ...progress, timeline: null };
  await act(async () =>
    receive({
      topic: "conversation:c1",
      seq: 3,
      type: "event",
      payload: {
        type: "agent_changed",
        conversation_id: "c1",
        seq: 3,
        created_at: 3,
        sdk_uuid: null,
        payload: { from: "claude", to: "codex" },
      },
    }),
  );
  expect(screen.queryByRole("list", { name: "タスクの木" })).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "戻る" })));
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it("（US-081）スマホのタイムラインで、各タスクの行の 2 段目に状態の名前・割合・かかった時間が出て、時間の分からない行には「時間」が出ず、30 秒ごとに時間が進む", async () => {
  const { services, conversation } = appServices("/conversations/c1");
  const now = conversation.clock.now();
  const minute = 60_000;
  const progress: ProgressResponse = {
    conversationId: "c1",
    activity: null,
    readError: null,
    timeline: {
      defaultTreeId: "root",
      trees: [
        {
          id: "root",
          title: "予約の期限",
          status: "in_progress",
          completed: 0.5,
          parts: { pending: 0.25, in_progress: 0.25, completed: 0.25, blocked: 0.25 },
          leaves: { pending: 1, in_progress: 1, completed: 1, blocked: 1, total: 4 },
          startedAt: null,
        },
      ],
      tasks: [
        task(
          "root",
          null,
          "予約の期限\n2 行目",
          "in_progress",
          now - 45_000,
          null,
          0,
          now - 45_000,
        ),
        task(
          "plan",
          "root",
          "計画を立てる",
          "completed",
          now - 30 * minute,
          now - 5 * minute,
          25 * minute,
          null,
        ),
        task("check", "root", "確かめる", "completed", null, now - 5 * minute),
        task("stop", "root", "止めた作業", "blocked"),
        task("later", "root", "後の作業", "pending", now - 30 * minute),
      ],
      history: [],
      recap: null,
      reports: [],
      comments: [],
      unresolvedComments: [],
    },
  };
  let current = progress;
  const progressApi = vi.fn(async () => current);
  services.conversations.progress = progressApi;
  let receive: Parameters<LifecycleFeed>[1] = () => {};
  services.watchTimeline = vi.fn((_topic, listener) => {
    receive = listener;
    return () => {};
  });
  await openPhone(services);
  fireEvent.click(await screen.findByRole("button", { name: "この会話" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "タイムライン" }));
  });
  const rows = () => screen.getAllByRole("listitem").map((row) => row.textContent);

  expect(rows()).toEqual([
    "◐予約の期限進行中50.00%時間 1分未満",
    "●計画を立てる完了100.00%時間 25分",
    "●確かめる完了100.00%",
    "✕止めた作業停止50.00%",
    "○後の作業未着手0.00%",
  ]);
  act(() => conversation.clock.advance(30_000));
  expect(rows()[0]).toBe("◐予約の期限進行中50.00%時間 1分");
  current = {
    ...progress,
    timeline: {
      ...progress.timeline!,
      tasks: progress.timeline!.tasks.map((item) =>
        item.id === "root" ? { ...item, workTimeMs: 60_000, growingSince: null } : item,
      ),
    },
  };
  await act(async () =>
    receive({
      topic: "conversation:c1",
      seq: 1,
      type: "changed",
      payload: { parts: ["timeline"] },
    }),
  );
  await waitFor(() => expect(rows()[0]).toBe("◐予約の期限進行中50.00%時間 1分"));
  act(() => conversation.clock.advance(30_000));
  expect(rows()[0]).toBe("◐予約の期限進行中50.00%時間 1分");
  const before = progressApi.mock.calls.length;
  await act(async () =>
    receive({
      topic: "conversation:c1",
      seq: 5,
      type: "event",
      payload: {
        type: "user_message",
        conversation_id: "c1",
        seq: 5,
        created_at: 5000,
        sdk_uuid: null,
        payload: { text: "次", images: [], origin: "developer" },
      },
    } as Parameters<typeof receive>[0]),
  );
  await waitFor(() => expect(progressApi.mock.calls.length).toBe(before + 1));
  const afterUser = progressApi.mock.calls.length;
  await act(async () =>
    receive({
      topic: "conversation:c1",
      seq: 6,
      type: "event",
      payload: {
        type: "tool_use",
        conversation_id: "c1",
        seq: 6,
        created_at: 6000,
        sdk_uuid: null,
        payload: { tool_use_id: "b1", name: "Bash", input: {}, parent_tool_use_id: null },
      },
    } as Parameters<typeof receive>[0]),
  );
  await act(async () => {
    await Promise.resolve();
  });
  expect(progressApi.mock.calls.length).toBe(afterUser);
});

it("（US-081）会話のファイルの一覧で名前を絞り込み (欄から外れずに書き続けられる)、ファイルを押すと中身を行番号付きで読める", async () => {
  const files = {
    list: vi.fn(async () => ({
      files: ["README.md", "src/order/confirm.ts", "src/order/cancel.ts"],
      truncated: false,
      changed: [],
    })),
    content: vi.fn(async (_id: string, path: string) => ({
      path,
      kind: "text" as const,
      size: 30,
      content: "export function confirm() {\n  return true;\n}\n",
    })),
  };
  const { services } = appServices("/conversations/c1/files", { files: () => files });
  await openPhone(services);

  const field = await screen.findByRole("searchbox", { name: "ファイルの名前" });
  field.focus();
  fireEvent.change(field, { target: { value: "confirm" } });
  expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["confirm.ts"]);
  expect(document.activeElement).toBe(screen.getByRole("searchbox", { name: "ファイルの名前" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("link", { name: "confirm.ts" }));
  });

  expect(services.navigation.current()).toBe(
    "/conversations/c1/file?path=src%2Forder%2Fconfirm.ts",
  );
  expect(files.content.mock.calls.map(([id, path]) => [id, path])).toEqual([
    ["c1", "src/order/confirm.ts"],
  ]);
  expect(
    [...document.querySelectorAll("[data-line-number]")].map((line) => line.textContent),
  ).toEqual(["1export function confirm() {", "2  return true;", "3}", "4"]);
});

it("ファイルの一覧で、API がファイルの一部だけを返すと、一部だけを出している旨を出す", async () => {
  const files = {
    list: vi.fn(async () => ({ files: ["README.md"], truncated: true, changed: [] })),
    content: vi.fn(),
  };
  const { services } = appServices("/conversations/c1/files", { files: () => files });
  await openPhone(services);

  await screen.findByRole("link", { name: "README.md" });

  expect([...screen.getByRole("main").querySelectorAll("p")].map((row) => row.textContent)).toEqual(
    ["ファイルが多いため、一部だけを出しています"],
  );
});

const recapProgress = (
  recap: NonNullable<ProgressResponse["timeline"]>["recap"],
): ProgressResponse => ({
  conversationId: "c1",
  activity: null,
  readError: null,
  timeline: {
    defaultTreeId: "root",
    trees: [
      {
        id: "root",
        title: "予約の期限",
        status: "in_progress",
        completed: 0.5,
        parts: { pending: 0, in_progress: 1, completed: 0, blocked: 0 },
        leaves: { pending: 0, in_progress: 1, completed: 0, blocked: 0, total: 1 },
        startedAt: null,
      },
    ],
    tasks: [task("root", null, "予約の期限", "in_progress")],
    history: [],
    recap,
    reports: [],
    comments: [],
    unresolvedComments: [],
  },
});

it("（US-093）スマホで会話を開くと、上の帯に概要の目的と現状が出て、帯を押すとタイムラインの先頭に概要が出て、作業が終わると「(作業中)」が外れる", async () => {
  const data = snapshot({ runState: "working" });
  const conversation = conversationFixture(data, [userMessage(1, "始めて")]);
  const at = new Date(conversation.clock.now());
  at.setHours(13, 42, 0, 0);
  const { services } = appServices("/conversations/c1", {}, conversation);
  const shown = new Set<ConversationStore>();
  services.conversations.show = (store) => {
    shown.add(store);
    return () => shown.delete(store);
  };
  services.conversations.progress = vi.fn(async () =>
    recapProgress({
      at: at.getTime(),
      purpose: "注文 CSV の文字化けを直す",
      status: "書き出しの正常系が終わった",
      decisions: ["UTF-8 の BOM 付きにする"],
      pending: [],
      next: ["BOM 付きのテストを書く", "Excel で確かめる"],
    }),
  );
  await openPhone(services);

  const band = await screen.findByRole("button", { name: /^目的/ });
  expect(band.textContent).toBe(
    "目的注文 CSV の文字化けを直す現状(作業中) 書き出しの正常系が終わった›13:42",
  );
  await act(async () => fireEvent.click(band));

  expect(screen.getByRole("region", { name: "概要" }).textContent).toBe(
    [
      "概要13:42 にまとめた",
      "目的注文 CSV の文字化けを直す",
      "現状(作業中) 書き出しの正常系が終わった",
      "決定事項•UTF-8 の BOM 付きにする",
      "確認待ちありません",
      "次の作業•BOM 付きのテストを書く•Excel で確かめる",
    ].join(""),
  );
  expect(screen.getByRole("heading", { name: "計画" })).toBeTruthy();

  data.conversation = { ...data.conversation, runState: "idle" };
  await act(async () => {
    for (const store of shown)
      store.receive({
        topic: "conversation:c1",
        seq: 2,
        type: "state",
        payload: { run_state: "idle", stop_reason: null, resets_at: null },
      });
  });
  await waitFor(() =>
    expect(screen.getByRole("region", { name: "概要" }).textContent).toBe(
      [
        "概要13:42 にまとめた",
        "目的注文 CSV の文字化けを直す",
        "現状書き出しの正常系が終わった",
        "決定事項•UTF-8 の BOM 付きにする",
        "確認待ちありません",
        "次の作業•BOM 付きのテストを書く•Excel で確かめる",
      ].join(""),
    ),
  );
});

it("（US-093）スマホで概要がまだ無い会話を開くと、上の帯は出ず、タイムラインの先頭に概要がまだ無いことが出る", async () => {
  const { services } = appServices("/conversations/c1");
  services.conversations.progress = vi.fn(async () => recapProgress(null));
  await openPhone(services);

  await screen.findByText("始めて");
  expect(services.conversations.progress).toHaveBeenCalledWith({ kind: "conversation", id: "c1" });
  expect(screen.queryByRole("button", { name: /^目的/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "この会話" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "タイムライン" }));
  });
  expect(screen.getByRole("region", { name: "概要" }).textContent).toBe(
    "概要概要はまだありません。AI が作業を始めると、3 分ごとにまとめます。",
  );
});

it("（US-093）スマホの会話を開いたあとに概要ができると、タイムラインの変化の知らせで上の帯が出る", async () => {
  const { services, conversation } = appServices("/conversations/c1");
  const at = new Date(conversation.clock.now());
  at.setHours(13, 42, 0, 0);
  let current = recapProgress(null);
  services.conversations.progress = vi.fn(async () => current);
  let receive: Parameters<LifecycleFeed>[1] = () => {};
  services.conversations.watchTimeline = vi.fn((_topic, listener) => {
    receive = listener;
    return () => {};
  });
  await openPhone(services);
  await screen.findByText("始めて");
  expect(services.conversations.watchTimeline).toHaveBeenCalledWith(
    "conversation:c1",
    expect.any(Function),
    undefined,
  );

  current = recapProgress({
    at: at.getTime(),
    purpose: "注文 CSV の文字化けを直す",
    status: "書き出しの正常系が終わった",
    decisions: [],
    pending: [],
    next: [],
  });
  await act(async () =>
    receive({
      topic: "conversation:c1",
      seq: 2,
      type: "changed",
      payload: { parts: ["timeline"] },
    }),
  );

  expect((await screen.findByRole("button", { name: /^目的/ })).textContent).toBe(
    "目的注文 CSV の文字化けを直す現状書き出しの正常系が終わった›13:42",
  );
});

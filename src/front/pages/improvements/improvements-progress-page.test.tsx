import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type {
  ImprovementEvent,
  ImprovementRoundProgress,
  ImprovementSummary,
  ImprovementsProgress,
  ProposalEvent,
  RoundEvent,
} from "../../../shared/api/improvements";
import type { ServerMessage } from "../../../shared/ws";
import { BufferController } from "../../buffer/controller";
import { Layout } from "../../buffer/Layout";
import type { ImprovementsApi } from "../../lib/improvements-api";
import { loadImprovementsProgressScreen } from "./improvements-progress-page";

afterEach(cleanup);

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const round = (over: Partial<ImprovementRoundProgress> = {}): ImprovementRoundProgress => ({
  kind: "daily",
  startedAt: 100,
  finishedAt: null,
  running: true,
  error: null,
  steps: [
    { step: "pick", state: "done", done: 12, total: 12 },
    { step: "summarize", state: "done", done: 2, total: 2 },
    { step: "propose", state: "doing", done: 3, total: 8 },
  ],
  events: [],
  ...over,
});

const proposal = (
  id: string,
  state: ImprovementSummary["state"],
  event: ImprovementEvent,
  title: string,
  at = 200,
): ProposalEvent => ({
  id,
  at,
  improvement: {
    id: `imp-${id}`,
    title,
    source: "lessons",
    target: "harness",
    project: null,
    repository: "owner/harness",
    state,
  },
  event,
});

const picked = (id: string, at: number, title: string, candidates = 1): RoundEvent => ({
  id,
  at,
  kind: "picked",
  conversationId: "c1",
  title,
  candidates,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const follows = (first: Element, second: Element) =>
  (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

async function mount(options: {
  progress: () => Promise<ImprovementsProgress>;
  place?: { read: () => string | null; remember: (id: string) => void };
}) {
  const receivers = new Map<string, (message?: ServerMessage) => void>();
  const api = { progress: vi.fn(options.progress) } as unknown as ImprovementsApi;
  const navigate = vi.fn();
  const controller = new BufferController({ url: "/improvements/progress", navigate });
  const shown = await loadImprovementsProgressScreen({
    controller,
    api,
    subscribe: (topic, receive) => {
      receivers.set(topic, receive);
      return () => receivers.delete(topic);
    },
    formatTime: (at) => `T${at}`,
    place: options.place ?? { read: () => null, remember: () => {} },
  });
  await act(async () => {
    render(<Layout controller={controller} main={shown.content} />);
  });
  await act(async () => {
    await tick();
  });
  const host = () => screen.getByRole("group", { name: "バッファ" });
  const press = async (key: string) => {
    await act(async () => {
      fireEvent.keyDown(host(), { key });
      await tick();
    });
  };
  const send = async (topic: string, message?: ServerMessage) => {
    await act(async () => {
      receivers.get(topic)!(message);
      await tick();
    });
  };
  const current = () => document.querySelector('[aria-current="true"]');
  const status = () => within(screen.getByRole("region", { name: "改善案" })).getByRole("status");
  return { api, navigate, controller, host, press, send, current, status };
}

it("（US-089）改善案の進捗の画面は、回の種類と開始時刻、手順と件数、できごとを新しい順に並べ、改善案の状態の移り変わりも出す", async () => {
  const data: ImprovementsProgress = {
    round: round({
      events: [
        {
          id: "r1",
          at: 200,
          kind: "proposal_created",
          improvementId: "imp-p1",
          title: "索引の確認を足す",
          lessons: 2,
        },
        picked("r2", 199, "注文 CSV", 2),
        {
          id: "r3",
          at: 198,
          kind: "pick_failed",
          conversationId: "c2",
          title: "予約 API",
          reason: "会話 1 本の抽出が 15 分以内に終わりませんでした。",
        },
      ],
    }),
    proposalEvents: [
      proposal("p1", "open", { kind: "created", lessons: 2 }, "索引の確認を足す", 204),
      proposal("p2", "applied", { kind: "apply_succeeded", count: 2 }, "索引の確認を足す", 203),
      proposal("p3", "rejected", { kind: "rejected", reason: "要らない" }, "別の案", 202),
      proposal(
        "p4",
        "open",
        {
          kind: "apply_failed",
          failures: [
            {
              repository: "owner/harness",
              path: "a.md",
              range: { start: 1, end: 2 },
              itemId: "i1",
              reason: "push を拒まれました",
            },
          ],
        },
        "失敗した案",
        201,
      ),
    ],
    proposalEventsMore: false,
  };
  const { current, status } = await mount({ progress: async () => data });
  expect(screen.getByRole("heading", { level: 2, name: "改善案の進捗" })).toBeTruthy();
  expect(screen.getByText("j / k 選ぶ Enter 開く r 読み直す")).toBeTruthy();
  expect(current()?.textContent).toBe("改善案の画面へ");
  expect(screen.getByText("毎日の回 · T100 に開始")).toBeTruthy();
  expect(status().textContent).toBe("◌改善案を作っています 3 / 8 件 · 37.50%");
  expect(screen.getByRole("progressbar", { name: "進捗" }).getAttribute("aria-valuenow")).toBe(
    "37.5",
  );
  const stepRow = (name: string) => screen.getByText(name).parentElement?.textContent;
  expect(stepRow("会話から教訓を拾う")).toBe("会話から教訓を拾う完了12 / 12 件");
  expect(stepRow("教訓をまとめる")).toBe("教訓をまとめる完了2 / 2 件");
  expect(stepRow("改善案を作る")).toBe("改善案を作る進行中3 / 8 件");
  const created = screen.getByText("教訓 2 件から改善案「索引の確認を足す」を作りました");
  const pickedText = screen.getByText("会話「注文 CSV」から教訓を 2 件拾いました");
  const failed = screen.getByText(
    "会話「予約 API」の教訓を拾えませんでした: 会話 1 本の抽出が 15 分以内に終わりませんでした。",
  );
  expect(created.parentElement?.textContent).toBe(
    "T200教訓 2 件から改善案「索引の確認を足す」を作りました",
  );
  expect(follows(created, pickedText)).toBe(true);
  expect(follows(pickedText, failed)).toBe(true);
  expect(failed.className.includes("text-wait")).toBe(true);
  expect(pickedText.className.includes("text-wait")).toBe(false);
  expect(
    screen.getByText(
      "改善案ができたとき、採用・却下を選んだとき、反映したときの記録です。新しいものが上です",
    ),
  ).toBeTruthy();
  const proposalRow = (text: string) => screen.getByText(text).closest("div");
  expect(proposalRow("改善案「索引の確認を足す」ができました")?.textContent).toBe(
    "T204改善案「索引の確認を足す」ができましたAI の開発手順",
  );
  expect(proposalRow("改善案「索引の確認を足す」の変更 2 件を反映しました")?.textContent).toBe(
    "T203改善案「索引の確認を足す」の変更 2 件を反映しました",
  );
  expect(
    screen
      .getByText("改善案「索引の確認を足す」の変更 2 件を反映しました")
      .className.includes("text-done"),
  ).toBe(true);
  expect(proposalRow("改善案「別の案」を却下しました")?.textContent).toBe(
    "T202改善案「別の案」を却下しました理由: 要らない",
  );
  expect(
    screen.getByText("改善案「失敗した案」の反映に失敗しました").className.includes("text-wait"),
  ).toBe(true);
  const failure = screen.getByText("push を拒まれました — owner/harness の a.md — 行 1〜2");
  expect(failure.className.includes("text-wait")).toBe(true);
  expect(
    follows(
      screen.getByText("改善案「索引の確認を足す」ができました"),
      screen.getByText("改善案「索引の確認を足す」の変更 2 件を反映しました"),
    ),
  ).toBe(true);
  expect(
    follows(
      screen.getByText("改善案「索引の確認を足す」の変更 2 件を反映しました"),
      screen.getByText("改善案「別の案」を却下しました"),
    ),
  ).toBe(true);
  expect(
    follows(
      screen.getByText("改善案「別の案」を却下しました"),
      screen.getByText("改善案「失敗した案」の反映に失敗しました"),
    ),
  ).toBe(true);
  expect(screen.queryByText("古い動きは省いています")).toBeNull();
});

it("進捗の画面は、失敗して終わった回の失敗の理由と手順の中断を出し、動いているときの状態は出さない", async () => {
  const data: ImprovementsProgress = {
    round: round({
      running: false,
      finishedAt: 150,
      error: "改善案を作る基準のファイルを読めませんでした。",
      steps: [
        { step: "pick", state: "done", done: 12, total: 12 },
        { step: "summarize", state: "interrupted", done: 1, total: 2 },
        { step: "propose", state: "pending", done: 0, total: 0 },
      ],
      events: [],
    }),
    proposalEvents: [],
    proposalEventsMore: false,
  };
  await mount({ progress: async () => data });
  expect(screen.getByText("毎日の回 · T100 に開始")).toBeTruthy();
  expect(screen.getByText("失敗しました")).toBeTruthy();
  expect(
    screen.getByText("最後の回の失敗: 改善案を作る基準のファイルを読めませんでした。"),
  ).toBeTruthy();
  expect(screen.getByText("次の回が始まると消えます")).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "改善案" })).queryByRole("status")).toBeNull();
  const stepRow = (name: string) => screen.getByText(name).parentElement?.textContent;
  expect(stepRow("会話から教訓を拾う")).toBe("会話から教訓を拾う完了12 / 12 件");
  expect(stepRow("教訓をまとめる")).toBe("教訓をまとめる中断1 / 2 件");
  expect(stepRow("改善案を作る")).toBe("改善案を作る未着手");
  expect(screen.getByText("まだできごとはありません")).toBeTruthy();
});

it("（US-089）進捗の画面の改善案の動きの行で Enter を押すと、未反映ならその改善案を開き、反映済みか却下済みなら何も起きない", async () => {
  const data: ImprovementsProgress = {
    round: round({ events: [picked("r1", 150, "注文", 1)] }),
    proposalEvents: [
      proposal("p-open", "open", { kind: "created", lessons: 1 }, "案 A"),
      proposal("p-adopted", "adopted", { kind: "adopted" }, "案 E"),
      proposal("p-applying", "applying", { kind: "apply_started", count: 1 }, "案 B"),
      proposal("p-applied", "applied", { kind: "apply_succeeded", count: 1 }, "案 C"),
      proposal("p-rejected", "rejected", { kind: "rejected", reason: "要らない" }, "案 D"),
    ],
    proposalEventsMore: false,
  };
  const { navigate, host, press, current } = await mount({ progress: async () => data });
  await act(async () => host().focus());
  await press("Enter");
  expect(navigate).toHaveBeenLastCalledWith("/improvements");
  vi.mocked(navigate).mockClear();
  await press("j");
  expect(current()?.textContent).toBe("T150会話「注文」から教訓を 1 件拾いました");
  expect(current()?.className.includes("outline-accent")).toBe(true);
  await press("Enter");
  expect(navigate).not.toHaveBeenCalled();
  await press("j");
  expect(current()?.textContent).toBe("T200改善案「案 A」ができましたAI の開発手順");
  await press("Enter");
  expect(navigate).toHaveBeenLastCalledWith("/improvements/imp-p-open");
  vi.mocked(navigate).mockClear();
  await press("j");
  expect(current()?.textContent).toBe("T200改善案「案 E」を採用しました");
  await press("Enter");
  expect(navigate).toHaveBeenLastCalledWith("/improvements/imp-p-adopted");
  vi.mocked(navigate).mockClear();
  await press("j");
  expect(current()?.textContent).toBe("T200改善案「案 B」の変更 1 件を反映しています");
  await press("Enter");
  expect(navigate).toHaveBeenLastCalledWith("/improvements/imp-p-applying");
  vi.mocked(navigate).mockClear();
  await press("j");
  expect(current()?.textContent).toBe("T200改善案「案 C」の変更 1 件を反映しました");
  await press("Enter");
  expect(navigate).not.toHaveBeenCalled();
  await press("j");
  expect(current()?.textContent).toBe("T200改善案「案 D」を却下しました理由: 要らない");
  await press("Enter");
  expect(navigate).not.toHaveBeenCalled();
  await press("j");
  expect(current()?.textContent).toBe("T200改善案「案 D」を却下しました理由: 要らない");
  await press("G");
  expect(current()?.textContent).toBe("T200改善案「案 D」を却下しました理由: 要らない");
  await press("k");
  expect(current()?.textContent).toBe("T200改善案「案 C」の変更 1 件を反映しました");
  await press("g");
  await press("g");
  expect(current()?.textContent).toBe("改善案の画面へ");
  await press("ArrowDown");
  expect(current()?.textContent).toBe("T150会話「注文」から教訓を 1 件拾いました");
  await press("ArrowUp");
  expect(current()?.textContent).toBe("改善案の画面へ");
});

it("（US-089）進捗の画面は読み込めなかった文を出して r で読み直し、読み直しのあいだは前の中身を残す", async () => {
  const first = deferred<ImprovementsProgress>();
  const second = deferred<ImprovementsProgress>();
  const third = deferred<ImprovementsProgress>();
  const calls = [first.promise, second.promise, third.promise];
  const progress = vi.fn(() => calls.shift()!);
  const { host, press, status } = await mount({ progress });
  expect(status().textContent).toBe("読み込んでいます…");
  await act(async () => {
    first.reject(new Error("つながりません"));
    await tick();
  });
  expect(screen.getByRole("alert").textContent).toBe(
    "進捗を読み込めませんでした。r で読み直します。",
  );
  await act(async () => host().focus());
  await press("r");
  expect(progress).toHaveBeenCalledTimes(2);
  expect(screen.getByText("読み込んでいます…")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  await act(async () => {
    second.resolve({ round: null, proposalEvents: [], proposalEventsMore: false });
    await tick();
  });
  expect(screen.getByText("まとめている回はありません")).toBeTruthy();
  expect(screen.getByText("まだ改善案の動きはありません")).toBeTruthy();
  await press("r");
  expect(progress).toHaveBeenCalledTimes(3);
  expect(screen.getByText("まとめている回はありません")).toBeTruthy();
  expect(screen.getByText("読み込んでいます…")).toBeTruthy();
  await act(async () => {
    third.resolve({
      round: round({ events: [] }),
      proposalEvents: [],
      proposalEventsMore: false,
    });
    await tick();
  });
  expect(screen.getByText("毎日の回 · T100 に開始")).toBeTruthy();
  expect(screen.getByText("まだできごとはありません")).toBeTruthy();
});

it("（US-089）回が手順を進めると、進捗の画面は配信の更新を受けて読み直し、手順と件数とできごとが進む", async () => {
  let current: ImprovementsProgress = {
    round: round({ events: [picked("r1", 150, "注文", 1)] }),
    proposalEvents: [],
    proposalEventsMore: false,
  };
  const progress = vi.fn(async () => structuredClone(current));
  const { api, send, status } = await mount({ progress });
  expect(api.progress).toHaveBeenCalledTimes(1);
  expect(status().textContent).toBe("◌改善案を作っています 3 / 8 件 · 37.50%");
  current = {
    round: round({
      steps: [
        { step: "pick", state: "done", done: 12, total: 12 },
        { step: "summarize", state: "done", done: 2, total: 2 },
        { step: "propose", state: "doing", done: 5, total: 8 },
      ],
      events: [picked("r2", 160, "在庫", 2), picked("r1", 150, "注文", 1)],
    }),
    proposalEvents: [],
    proposalEventsMore: false,
  };
  await send("improvements", {
    topic: "improvements",
    seq: 1,
    type: "changed",
    payload: {},
  });
  expect(api.progress).toHaveBeenCalledTimes(2);
  expect(status().textContent).toBe("◌改善案を作っています 5 / 8 件 · 62.50%");
  expect(screen.getByText("会話「在庫」から教訓を 2 件拾いました")).toBeTruthy();
  expect(screen.getByText("会話「注文」から教訓を 1 件拾いました")).toBeTruthy();
  current = {
    round: round({
      steps: [
        { step: "pick", state: "done", done: 12, total: 12 },
        { step: "summarize", state: "done", done: 2, total: 2 },
        { step: "propose", state: "doing", done: 8, total: 8 },
      ],
      events: [
        {
          id: "r3",
          at: 170,
          kind: "proposal_created",
          improvementId: "imp1",
          title: "案",
          lessons: 2,
        },
        picked("r2", 160, "在庫", 2),
        picked("r1", 150, "注文", 1),
      ],
    }),
    proposalEvents: [],
    proposalEventsMore: false,
  };
  await send("app", {
    topic: "app",
    seq: 2,
    type: "runner",
    payload: { connected: true },
  });
  expect(api.progress).toHaveBeenCalledTimes(2);
  await send("app", {
    topic: "app",
    seq: 3,
    type: "settings_changed",
    payload: {},
  });
  expect(api.progress).toHaveBeenCalledTimes(3);
  expect(status().textContent).toBe("◌改善案を作っています 8 / 8 件 · 100.00%");
  expect(screen.getByText("教訓 2 件から改善案「案」を作りました")).toBeTruthy();
});

it("進捗の画面は、200 件より古い改善案の動きがあるときだけ一覧の末尾に古い動きは省いていますと出す", async () => {
  const events = [proposal("p1", "open", { kind: "created", lessons: 1 }, "案 A", 204)];
  const first = await mount({
    progress: async () => ({
      round: round({ events: [] }),
      proposalEvents: events,
      proposalEventsMore: true,
    }),
  });
  expect(first.api.progress).toHaveBeenCalledTimes(1);
  expect(screen.getByText("まだできごとはありません")).toBeTruthy();
  const event = screen.getByText("改善案「案 A」ができました");
  const more = screen.getByText("古い動きは省いています");
  expect(follows(event, more)).toBe(true);
  cleanup();
  await mount({
    progress: async () => ({
      round: round({ events: [] }),
      proposalEvents: events,
      proposalEventsMore: false,
    }),
  });
  expect(screen.getByText("改善案「案 A」ができました")).toBeTruthy();
  expect(screen.queryByText("古い動きは省いています")).toBeNull();
});

it("進捗の画面は、覚えていた要素がまだあればそこを選び、無ければ先頭を選び、選びを移すと覚える", async () => {
  const data: ImprovementsProgress = {
    round: round({ events: [] }),
    proposalEvents: [
      proposal("p1", "open", { kind: "created", lessons: 1 }, "案 A", 204),
      proposal("p2", "open", { kind: "created", lessons: 1 }, "案 B", 203),
    ],
    proposalEventsMore: false,
  };
  const remember = vi.fn();
  const first = await mount({
    progress: async () => data,
    place: { read: () => "p2", remember },
  });
  expect(first.current()?.textContent).toBe("T203改善案「案 B」ができましたAI の開発手順");
  await first.press("k");
  expect(first.current()?.textContent).toBe("T204改善案「案 A」ができましたAI の開発手順");
  expect(remember).toHaveBeenLastCalledWith("p1");
  await first.press("j");
  expect(remember).toHaveBeenLastCalledWith("p2");
  await first.press("g");
  await first.press("g");
  expect(remember).toHaveBeenLastCalledWith("back");
  cleanup();
  const second = await mount({
    progress: async () => data,
    place: { read: () => "missing", remember: () => {} },
  });
  expect(second.current()?.textContent).toBe("改善案の画面へ");
});

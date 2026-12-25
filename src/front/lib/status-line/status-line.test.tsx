import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type {
  PublicStatusLine,
  UsageWindows,
  UsageWindowsResponse,
} from "../../../shared/status-line";
import { App } from "../../App";
import { BufferController } from "../../buffer/controller";
import { deferred } from "../../deferred.test-support";
import { InboxPage } from "../../pages/inbox";
import { createNavigation } from "../../shell/navigation";
import { createConversationApi } from "../conversation/api";
import type { Event, Snapshot } from "../conversation/types";
import { createConversationWorkspace } from "../conversation/workspace";
import { inboxFixture, pageOptions } from "../inbox.test-support";
import type { RealtimeSocket } from "../realtime";
import type { ServerMessage } from "../../../shared/ws";
import { createStockApi } from "../stock/api";
import { createStatusLineSource } from "./use-status-line";

const stops: (() => void)[] = [];
afterEach(() => {
  cleanup();
  stops.splice(0).forEach((stop) => stop());
  served = snapshot;
  servedEvents = [seed];
  eventReads.length = 0;
  time = now;
});

const now = Date.parse("2026-12-01T09:00:00+09:00");
const sevenDay = { percent: 78, resetsAt: Date.parse("2026-12-06T16:00:00+09:00") };
const windows: UsageWindows = { fiveHour: null, sevenDay, observedAt: now };
const statusLine: PublicStatusLine = {
  model: "Opus 5.5",
  effort: "high",
  thinking: true,
  fast: false,
  apiDurationMs: 397_000,
  contextPercent: 15.2,
  sessionId: "a02857f8-1c2d-4e5f-8a9b-0c1d2e3f4a5b",
};
const snapshot: Snapshot = {
  conversation: {
    id: "c",
    projectId: "p",
    projectName: "p",
    title: "決済",
    kind: "chat",
    apiProvider: "default",
    agent: "claude",
    parentConversationId: null,
    cwd: "/p",
    worktree: null,
    runState: "idle",
    stopReason: null,
    resetsAt: null,
    lastSeq: 1,
    lastReadSeq: 0,
    lastPosition: null,
    closedAt: null,
  },
  draft: null,
  queue: [],
  pendingAnswers: null,
  pendingPermission: null,
  backgroundWait: null,
  statusLine,
};
let served = snapshot;
const seed: Event = {
  seq: 1,
  createdAt: 1,
  type: "assistant_text",
  payload: { text: "決済の確認を進めます。", parent_tool_use_id: null },
};
let servedEvents: Event[] = [seed];
let time = now;
const eventReads: Promise<unknown>[] = [];
const conversationApi = createConversationApi(async (input) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.includes("/conversations/t1"))
    return Response.json(
      url.includes("/events")
        ? { events: [], hasMore: false, lastSeq: 0 }
        : {
            ...snapshot,
            conversation: {
              ...snapshot.conversation,
              kind: "thread",
              id: "t1",
              parentConversationId: "c",
              title: "在庫",
            },
          },
    );
  if (!url.includes("/conversations/c"))
    return Response.json({ error: { code: "not_found", message: "ありません" } }, { status: 404 });
  return Response.json(
    url.includes("/events")
      ? { events: servedEvents, hasMore: false, lastSeq: servedEvents.length }
      : structuredClone(served),
  );
});
const api: typeof conversationApi = {
  ...conversationApi,
  events: (id, after) => {
    const read = conversationApi.events(id, after);
    eventReads.push(read);
    return read;
  },
};
const retries: (() => void)[] = [];
const env = {
  clientId: "tab",
  id: () => "id",
  now: () => time,
  schedule: (run: () => void, ms: number) => {
    if (ms === 500) retries.push(run);
    return () => {};
  },
};
const status = () => screen.getByRole("status").textContent;

function fakeClock(start: number) {
  let time = start;
  let timers: { at: number; run: () => void }[] = [];
  return {
    now: () => time,
    schedule: (run: () => void, ms: number) => {
      const timer = { at: ms > 2 ** 31 - 1 ? time : time + ms, run };
      timers.push(timer);
      return () => {
        timers = timers.filter((other) => other !== timer);
      };
    },
    advance(ms: number) {
      time += ms;
      for (let runs = 0; ; runs++) {
        const due = timers.find((timer) => timer.at <= time);
        if (!due) return;
        if (runs === 100) throw new Error("過ぎた時刻の処理が仕掛け直され続ける");
        timers = timers.filter((timer) => timer !== due);
        due.run();
      }
    },
  };
}

function realtimeStub(): RealtimeSocket {
  return { onopen: null, onclose: null, onmessage: null, onerror: null, send() {}, close() {} };
}

const progress = {
  api: async () => ({ conversationId: "c", activity: null, timeline: null, readError: null }),
  storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
};

async function openApp(
  fetched: (UsageWindows | null)[] = [windows],
  options: Parameters<typeof createConversationWorkspace>[4] & {
    get?: typeof api.get;
    fetchWindows?: () => Promise<UsageWindowsResponse>;
  } = {},
  workspaceName?: string,
) {
  const navigation = createNavigation({ kind: "home" }, () => {});
  const controller = new BufferController({ navigate: navigation.navigate });
  if (workspaceName)
    controller.options.workspace = { name: workspaceName, register: () => {}, picker: null };
  const realtime = realtimeStub();
  const { get = api.get, fetchWindows, ...workspaceOptions } = options;
  const workspace = createConversationWorkspace(
    { ...api, get },
    controller,
    env,
    () => realtime,
    workspaceOptions,
  );
  stops.push(workspace.start());
  let reads = 0;
  const clock = fakeClock(now);
  const source = createStatusLineSource({
    conversation: workspace.statusLine,
    subscribeApp: (receive) => workspace.subscribeChanges("app", receive),
    fetchWindows:
      fetchWindows ??
      (async () => ({
        windows: { claude: fetched[Math.min(reads++, fetched.length - 1)] ?? null, codex: null },
        agents: ["claude"],
      })),
    now: clock.now,
    schedule: clock.schedule,
    timeZone: "Asia/Tokyo",
  });
  render(
    <SWRConfig value={{ provider: () => new Map(), revalidateOnFocus: false }}>
      <App
        controller={controller}
        navigation={navigation}
        loadScreen={workspace.loadScreen}
        connection={workspace.connection}
        renderRight={workspace.renderRight}
        statusLine={source}
      />
    </SWRConfig>,
  );
  await act(async () => {
    stops.push(source.start());
    realtime.onopen?.();
  });
  const message = (data: unknown) =>
    act(() => realtime.onmessage?.({ data: JSON.stringify(data) }));
  return { controller, navigation, realtime, message, reads: () => reads, clock };
}

describe("ステータス行", () => {
  it("会話を開いたあとに、ステータス行の値が変わったと知らされると、会話を読み直してステータス行を新しい値に替える", async () => {
    const { controller, message } = await openApp();
    await act(async () => controller.navigate("/conversations/c"));
    await waitFor(() =>
      expect(status()).toBe(
        "NORMAL6m37s | ctx:15% | 7d:78% →12/6 16:00 | デフォルト / Opus 5.5, high, think | sid:a02857f8",
      ),
    );
    served = { ...snapshot, statusLine: { ...statusLine, contextPercent: 22.5 } };
    message({
      topic: "conversation:c",
      seq: 1,
      type: "changed",
      payload: { parts: ["status_line"] },
    });
    await waitFor(() =>
      expect(status()).toBe(
        "NORMAL6m37s | ctx:22% | 7d:78% →12/6 16:00 | デフォルト / Opus 5.5, high, think | sid:a02857f8",
      ),
    );
  });

  it("（US-078）AI が作業中の会話を開くと、作業中の表示は会話の本文に出てステータス行には出ず、一覧へ移ると消える", async () => {
    served = { ...snapshot, conversation: { ...snapshot.conversation, runState: "working" } };
    const { controller } = await openApp([windows], { progress }, "個人開発");
    await act(async () => controller.navigate("/conversations/c"));
    await waitFor(() =>
      expect(status()).toBe(
        "NORMAL個人開発6m37s | ctx:15% | 7d:78% →12/6 16:00 | デフォルト / Opus 5.5, high, think | sid:a02857f8",
      ),
    );
    const conversation = screen.getByRole("region", { name: "決済" });
    await waitFor(() =>
      expect(within(conversation).getByLabelText("作業中の状況").textContent).toBe("· 考え中…"),
    );
    const shown = {
      statusLine: within(screen.getByRole("status")).queryByLabelText("作業中の状況") !== null,
      conversation: conversation.querySelector('[aria-label="作業中の状況"]')?.textContent ?? null,
    };

    await act(async () => controller.navigate("/"));

    await waitFor(() => expect(status()).toBe("NORMAL個人開発7d:78% →12/6 16:00"));
    expect({ shown, after: screen.queryByLabelText("作業中の状況") }).toEqual({
      shown: { statusLine: false, conversation: "· 考え中…" },
      after: null,
    });
  });

  it("つなぎ直した後に再送された番の始まりでも材料を捨て、その後に受けた知らせの材料から速さを求める", async () => {
    served = { ...snapshot, conversation: { ...snapshot.conversation, runState: "working" } };
    servedEvents = [];
    const { controller, realtime, message } = await openApp([windows], { progress });
    await act(async () => controller.navigate("/conversations/c"));
    const working = () =>
      within(screen.getByRole("region", { name: "決済" })).queryByLabelText("作業中の状況")
        ?.textContent;
    await waitFor(() => expect(working()).toBe("· 考え中…"));
    const started: Event = {
      seq: 1,
      createdAt: now - 2000,
      type: "user_message",
      payload: { text: "依頼", images: [], origin: "developer" },
    };
    servedEvents = [started];
    message({
      topic: "conversation:c",
      seq: 1,
      type: "output_tokens",
      payload: { tokens: 999, decode: { tokens: 999, ms: 1000, streaming: false } },
    });
    act(() => realtime.onclose?.());
    act(() => retries.splice(0).forEach((retry) => retry()));
    await act(async () => realtime.onopen?.());

    message({
      topic: "conversation:c",
      seq: 1,
      type: "event",
      payload: { ...started, conversation_id: "c", sdk_uuid: null, created_at: started.createdAt },
    });
    expect(working()).toBe("· 考え中… (2秒)");
    message({
      topic: "conversation:c",
      seq: 1,
      type: "output_tokens",
      payload: { tokens: 1500, decode: { tokens: 1500, ms: 15000, streaming: true } },
    });
    time += 1000;
    message({
      topic: "conversation:c",
      seq: 1,
      type: "output_tokens",
      payload: { tokens: 1520, decode: { tokens: 1520, ms: 15200, streaming: true } },
    });

    expect(working()).toBe("· 考え中… (3秒 · ↓ 1.5k トークン · 100 tok/s)");
  });

  it("一覧へ移ってから同じ会話に戻ると、再送の知らせの材料で速さを求め、戻った後に新しく始まった番では材料を捨てて新しい知らせの材料で求める", async () => {
    served = { ...snapshot, conversation: { ...snapshot.conversation, runState: "working" } };
    servedEvents = [];
    const { controller, message } = await openApp([windows], { progress });
    await act(async () => controller.navigate("/conversations/c"));
    const working = () =>
      within(screen.getByRole("region", { name: "決済" })).queryByLabelText("作業中の状況")
        ?.textContent;
    await waitFor(() => expect(working()).toBe("· 考え中…"));
    await act(async () => controller.navigate("/"));
    const started: Event = {
      seq: 1,
      createdAt: now - 2000,
      type: "user_message",
      payload: { text: "依頼", images: [], origin: "developer" },
    };
    servedEvents = [started];
    await act(async () => controller.navigate("/conversations/c"));
    await act(() => Promise.all(eventReads));
    const event = (value: Event) =>
      message({
        topic: "conversation:c",
        seq: value.seq,
        type: "event",
        payload: { ...value, conversation_id: "c", sdk_uuid: null, created_at: value.createdAt },
      });

    event(started);
    message({
      topic: "conversation:c",
      seq: 1,
      type: "output_tokens",
      payload: { tokens: 1500, decode: { tokens: 1500, ms: 15000, streaming: true } },
    });
    time += 1000;
    message({
      topic: "conversation:c",
      seq: 1,
      type: "output_tokens",
      payload: { tokens: 1600, decode: { tokens: 1600, ms: 16000, streaming: true } },
    });
    const replay = working();
    event({ ...started, seq: 2, createdAt: time });
    time += 1000;
    message({
      topic: "conversation:c",
      seq: 2,
      type: "output_tokens",
      payload: { tokens: 100, decode: { tokens: 100, ms: 1000, streaming: true } },
    });

    expect({ replay, fresh: working() }).toEqual({
      replay: "· 考え中… (3秒 · ↓ 1.6k トークン · 100 tok/s)",
      fresh: "· 考え中… (1秒 · ↓ 100 トークン · 100 tok/s)",
    });
  });

  it("会話の URL にファイルなどの表示が付くと、その会話の値を出さない", async () => {
    const { controller } = await openApp();
    await act(async () => controller.navigate("/conversations/c"));
    await waitFor(() =>
      expect(status()).toBe(
        "NORMAL6m37s | ctx:15% | 7d:78% →12/6 16:00 | デフォルト / Opus 5.5, high, think | sid:a02857f8",
      ),
    );
    await act(async () => controller.navigate("/conversations/c/file?path=a.ts"));
    await waitFor(() => expect(status()).toBe("NORMAL7d:78% →12/6 16:00"));
  });

  it("主の会話の詳細を待つ間は一覧の利用枠を出さず、接続先が分かればモデルの通知前でも月枠を出す", async () => {
    const pending = deferred<Snapshot>();
    const { controller } = await openApp([], {
      get: () => pending.promise,
      fetchWindows: async () => ({
        agents: ["claude"],
        windows: {
          claude: windows,
          codex: null,
          "ollama-cloud": {
            fiveHour: null,
            sevenDay: null,
            monthly: { percent: 27, resetsAt: now + 60000 },
            observedAt: now,
          },
          fireworks: null,
        },
      }),
    });
    const list = status();
    await act(async () => controller.navigate("/conversations/c"));
    const loading = screen.getByRole("status", { name: "" }).textContent;
    await act(async () =>
      pending.resolve({
        ...snapshot,
        conversation: { ...snapshot.conversation, apiProvider: "ollama-cloud" },
        statusLine: undefined,
      }),
    );
    expect({ list, loading, loaded: status() }).toEqual({
      list: "NORMAL7d:78% →12/6 16:00",
      loading: "NORMAL",
      loaded: "NORMALollama m:27% →12/1 09:01",
    });
  });

  it("主の会話を開くたびに配信を逃した月枠を読み直し、右のスレッドに移っても保ち、消去・再取得・更新日時を反映する", async () => {
    const stock = createStockApi(async () => Response.json({ items: [], threads: [] }));
    const monthly = { percent: 27.5, resetsAt: Date.parse("2026-12-15T18:30:00+09:00") };
    const cloud = { fiveHour: null, sevenDay: null, monthly, observedAt: now };
    const response = (value: UsageWindows | null): UsageWindowsResponse => ({
      providers: ["ollama-cloud"],
      agents: [],
      windows: { claude: windows, codex: null, "ollama-cloud": value, fireworks: null },
    });
    let latest: UsageWindows | null = null;
    const { controller, clock, message } = await openApp([], {
      stock,
      fetchWindows: async () => response(latest),
    });
    const publish = (seq: number, value: UsageWindows | null) =>
      message({
        topic: "app",
        type: "usage_windows",
        seq,
        payload: response(value),
      });
    publish(1, cloud);
    const list = status();
    latest = { ...cloud, monthly: { ...monthly, percent: 45 } };
    served = {
      ...snapshot,
      conversation: { ...snapshot.conversation, apiProvider: "ollama-cloud" },
      statusLine: { ...statusLine, model: "deepseek-v4.1-flash:1214", contextPercent: 93.9176 },
    };
    await act(async () => controller.navigate("/conversations/c"));
    const first = status();
    await act(async () => controller.navigate("/"));
    latest = cloud;
    await act(async () => controller.navigate("/conversations/c"));
    const withMonth =
      "NORMAL6m37s | ctx:93% | m:27% →12/15 18:30 | Ollama Cloud / deepseek-v4.1-flash:1214, high, think | sid:a02857f8";
    await waitFor(() => expect(status()).toBe(withMonth));
    latest = null;
    await act(async () =>
      controller.openRight({ view: "stock-thread", target: "t1", parent: "c" }),
    );
    await screen.findByRole("region", { name: "スレッド: 在庫" });
    act(() => controller.focus("right"));
    const shown = status();
    publish(2, null);
    const cleared = status();
    publish(3, cloud);
    act(() => clock.advance(monthly.resetsAt - now - 1));
    const restored = status();
    act(() => clock.advance(1));
    const withoutMonth =
      "NORMAL6m37s | ctx:93% | Ollama Cloud / deepseek-v4.1-flash:1214, high, think | sid:a02857f8";
    expect({ list, first, shown, cleared, restored, expired: status() }).toEqual({
      list: "NORMALm:27% →12/15 18:30",
      first:
        "NORMAL6m37s | ctx:93% | m:45% →12/15 18:30 | Ollama Cloud / deepseek-v4.1-flash:1214, high, think | sid:a02857f8",
      shown: withMonth,
      cleared: withoutMonth,
      restored: withMonth,
      expired: withoutMonth,
    });
  });

  it("（US-083）Fireworks の会話では Nexus のプランの利用枠を出し、一覧の対象が複数になると fireworks の名前を付ける", async () => {
    const fireworks = {
      fiveHour: { percent: 2.9637631725, resetsAt: Date.parse("2026-12-26T03:07:00+09:00") },
      sevenDay: null,
      monthly: { percent: 43.505420118, resetsAt: Date.parse("2027-01-21T09:00:00+09:00") },
      observedAt: now,
    };
    const response: UsageWindowsResponse = {
      providers: ["fireworks"],
      agents: [],
      windows: {
        claude: windows,
        codex: null,
        "ollama-cloud": { ...windows, monthly: { percent: 27, resetsAt: sevenDay.resetsAt } },
        fireworks,
      },
    };
    const { controller, message } = await openApp([], { fetchWindows: async () => response });
    await waitFor(() => expect(status()).toBe("NORMAL5h:2% →12/26 03:07, m:43% →1/21 09:00"));
    served = {
      ...snapshot,
      conversation: { ...snapshot.conversation, apiProvider: "fireworks" },
      statusLine: {
        ...statusLine,
        model: "deepseek-v4p1-flash-1214-ultrafast",
        effort: "max",
        contextPercent: 93.9176,
      },
    };
    await act(async () => controller.navigate("/conversations/c"));
    await waitFor(() =>
      expect(status()).toBe(
        "NORMAL6m37s | ctx:93% | 5h:2% →12/26 03:07, m:43% →1/21 09:00 | Fireworks / deepseek-v4p1-flash-1214-ultrafast, max, think | sid:a02857f8",
      ),
    );
    message({
      topic: "app",
      seq: 1,
      type: "usage_windows",
      payload: {
        ...response,
        providers: ["claude", "ollama-cloud", "fireworks"],
        windows: {
          ...response.windows,
          fireworks: {
            ...fireworks,
            fiveHour: { percent: 10.2, resetsAt: fireworks.fiveHour.resetsAt },
          },
        },
      },
    });
    expect(status()).toBe(
      "NORMAL6m37s | ctx:93% | fireworks 5h:10% →12/26 03:07, m:43% →1/21 09:00 | Fireworks / deepseek-v4p1-flash-1214-ultrafast, max, think | sid:a02857f8",
    );
  });

  it("利用枠の配信を受けると利用枠の要素を替え、つなぎ直すと利用枠を読み直す", async () => {
    const reread: UsageWindows = {
      fiveHour: null,
      sevenDay: { percent: 90, resetsAt: null },
      observedAt: now,
    };
    const { message, realtime, reads } = await openApp([windows, windows, reread]);
    await waitFor(() => expect(status()).toBe("NORMAL7d:78% →12/6 16:00"));
    message({
      topic: "app",
      seq: 1,
      type: "usage_windows",
      payload: {
        agents: ["claude", "codex"],
        windows: {
          claude: { ...windows, fiveHour: { percent: 36, resetsAt: null } },
          codex: { ...windows, fiveHour: { percent: 52, resetsAt: null }, sevenDay: null },
          fireworks: null,
        },
      },
    });
    const received = status();
    act(() => realtime.onclose?.());
    act(() => retries.splice(0).forEach((retry) => retry()));
    await act(async () => realtime.onopen?.());
    await waitFor(() => expect(status()).toBe("NORMAL7d:90%"));
    expect({ received, reads: reads() }).toEqual({
      received: "NORMALclaude 5h:36%, 7d:78% →12/6 16:00 | codex 5h:52%",
      reads: 3,
    });
  });

  it("利用枠の戻る時刻を過ぎると、画面を移らなくても、過ぎた窓の戻る時刻だけが消える", async () => {
    const { clock } = await openApp([
      {
        fiveHour: { percent: 36, resetsAt: now + 60_000 },
        sevenDay: { percent: 78, resetsAt: now + 120_000 },
        observedAt: now,
      },
    ]);
    await waitFor(() => expect(status()).toBe("NORMAL5h:36% →12/1 09:01, 7d:78% →12/1 09:02"));
    act(() => clock.advance(60_000));
    const fiveHourPassed = status();
    act(() => clock.advance(60_000));
    expect({ fiveHourPassed, bothPassed: status() }).toEqual({
      fiveHourPassed: "NORMAL5h:36%, 7d:78% →12/1 09:02",
      bothPassed: "NORMAL5h:36%, 7d:78%",
    });
  });

  it("戻る時刻が 2^31-1 ms より先の窓も、時計を起こし続けずに戻る時刻を出し、過ぎると戻る時刻だけを消す", async () => {
    const thirtyDays = 30 * 24 * 60 * 60 * 1000;
    const { clock } = await openApp([
      {
        fiveHour: null,
        sevenDay: { percent: 78, resetsAt: now + thirtyDays },
        observedAt: now,
      },
    ]);
    await waitFor(() => expect(status()).toBe("NORMAL7d:78% →12/31 09:00"));
    act(() => clock.advance(1));
    const waiting = status();
    act(() => clock.advance(thirtyDays - 1));
    expect({ waiting, passed: status() }).toEqual({
      waiting: "NORMAL7d:78% →12/31 09:00",
      passed: "NORMAL7d:78%",
    });
  });

  it("一覧の画面でも、キーのヒント・件数・ウィンドウの名前・「:h ヘルプ」を出さない", async () => {
    const navigation = createNavigation({ kind: "home" }, () => {});
    const controller = new BufferController({ navigate: navigation.navigate });
    const { store } = inboxFixture();
    render(
      <App
        controller={controller}
        navigation={navigation}
        loadScreen={async () => ({
          kind: "ready",
          title: "一覧",
          fullWindow: true,
          content: <InboxPage {...pageOptions(store, controller)} />,
        })}
      />,
    );
    await screen.findByText("予約 API の壁打ち", { exact: true });
    expect(status()).toBe("NORMAL");
  });
});

it.each(["配信", "再接続後の読み込み"])(
  "古い利用枠の読み込みが、%sによるエージェントの組を上書きしない",
  async (update) => {
    const old: UsageWindowsResponse = {
      agents: ["claude"],
      windows: { claude: windows, codex: null, fireworks: null },
    };
    const latest: UsageWindowsResponse = {
      agents: ["codex"],
      windows: { claude: windows, codex: windows, fireworks: null },
    };
    let receive!: (message?: ServerMessage) => void;
    const reads: ((value: UsageWindowsResponse) => void)[] = [];
    const source = createStatusLineSource({
      conversation: { subscribe: () => () => {}, snapshot: () => null },
      subscribeApp: (listener) => {
        receive = listener;
        return () => {};
      },
      fetchWindows: () =>
        new Promise((resolve) => {
          reads.push(resolve);
        }),
      now: () => now,
      schedule: () => () => {},
    });
    stops.push(source.start());
    if (update === "配信") {
      receive({ topic: "app", seq: 1, type: "usage_windows", payload: latest });
    } else {
      receive();
      reads[1](latest);
      await Promise.resolve();
    }

    expect(source.snapshot().usage).toEqual(latest);
    reads[0](old);
    await Promise.resolve();

    expect(source.snapshot().usage).toEqual(latest);
  },
);

import { afterEach, describe, expect, it } from "vite-plus/test";
import { err, ok } from "neverthrow";
import { createTempHome, openMigratedDatabase, removeTempHome } from "../shared/db/test-helpers";
import { WsHub, type HubClient } from "./ws-hub";
import type { InboxRepositoryPort } from "./modules/inbox/domain/ports";
import type { ServerMessage } from "../shared/ws";
import type { RowPlacement } from "../shared/inbox/schema";

const home = createTempHome();
const database = openMigratedDatabase(home);
afterEach(() => {
  database.sqlite.exec("DELETE FROM conversations;");
});
function client() {
  const sent: ServerMessage[] = [];
  let closed = false;
  const socket: HubClient = {
    bufferedAmount: 0,
    send: (data) => sent.push(JSON.parse(data)),
    close: () => {
      closed = true;
    },
  };
  return { socket, sent, closed: () => closed };
}
function conversation(id: string, count: number) {
  database.sqlite
    .prepare(
      "INSERT INTO conversations (id, project_id, kind, cwd, run_state, last_seq) VALUES (?, 'p', 'chat', '/tmp', 'working', ?)",
    )
    .run(id, count);
  const insert = database.sqlite.prepare(
    "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES (?, ?, 'assistant_text', ?, ?)",
  );
  database.sqlite.transaction(() => {
    for (let seq = 1; seq <= count; seq++)
      insert.run(id, seq, JSON.stringify({ text: `text ${seq}`, parent_tool_use_id: null }), seq);
  })();
}
it("最後の番号の続きだけを送り、1000件を超えると記録を送らず読み直しを知らせる", () => {
  conversation("a", 1002);
  const hub = new WsHub(database.sqlite);
  const c = client();
  hub.add(c.socket);
  hub.receive(c.socket, { op: "subscribe", topic: "conversation:a", after: 1000 });
  expect(c.sent).toEqual(
    [1001, 1002].map((seq) => ({
      topic: "conversation:a",
      seq,
      type: "event",
      payload: {
        conversation_id: "a",
        seq,
        type: "assistant_text",
        payload: { text: `text ${seq}`, parent_tool_use_id: null },
        sdk_uuid: null,
        created_at: seq,
      },
    })),
  );
  const over = client();
  hub.add(over.socket);
  hub.receive(over.socket, { op: "subscribe", topic: "conversation:a", after: 1 });
  expect(over.sent).toEqual([
    { topic: "conversation:a", seq: 1002, type: "resync", payload: { last_seq: 1002 } },
  ]);
  const boundary = client();
  hub.add(boundary.socket);
  hub.receive(boundary.socket, { op: "subscribe", topic: "conversation:a", after: 2 });
  expect(boundary.sent.length).toBe(1000);
});
it("見えているページでshownに入れた対象だけを現在表示中とし、非表示と切断で外す", () => {
  const hub = new WsHub(database.sqlite);
  const a = client();
  const b = client();
  hub.add(a.socket);
  hub.add(b.socket);
  hub.receive(a.socket, { op: "subscribe", topic: "conversation:file" });
  hub.receive(a.socket, { op: "shown", topics: ["conversation:main"] });
  hub.receive(b.socket, { op: "shown", topics: ["conversation:other"] });
  expect(hub.shownTopics()).toEqual(new Set(["conversation:main", "conversation:other"]));
  hub.receive(a.socket, { op: "visibility", visible: false });
  expect(hub.shownTopics()).toEqual(new Set(["conversation:other"]));
  hub.remove(b.socket);
  expect(hub.shownTopics()).toEqual(new Set());
  hub.receive(a.socket, { op: "visibility", visible: true });
  expect(hub.shownTopics()).toEqual(new Set(["conversation:main"]));
});
it("状態が変わらない記録でもinboxへ知らせ、購読していない対象には送らない", () => {
  conversation("a", 1);
  const hub = new WsHub(database.sqlite);
  const a = client();
  const b = client();
  hub.add(a.socket);
  hub.add(b.socket);
  hub.receive(a.socket, { op: "subscribe", topic: "inbox" });
  hub.receive(b.socket, { op: "subscribe", topic: "conversation:other" });
  hub.notice({
    kind: "conversation",
    conversation_id: "a",
    project_id: "p",
    seq: 1,
    run_state: "working",
  });
  expect(a.sent).toEqual([
    {
      topic: "inbox",
      seq: 1,
      type: "changed",
      payload: { conversation_ids: ["a"], project_ids: ["p"] },
    },
  ]);
  expect(b.sent).toEqual([]);
});
it("送り待ちが8MiBを超える接続を閉じる", () => {
  const hub = new WsHub(database.sqlite);
  const c = client();
  hub.add(c.socket);
  hub.receive(c.socket, { op: "subscribe", topic: "inbox" });
  c.socket.bufferedAmount = 8 * 1024 * 1024;
  hub.notice({ kind: "project", project_id: "p" });
  expect(c.sent).toEqual([
    {
      topic: "inbox",
      seq: 1,
      type: "changed",
      payload: { conversation_ids: [], project_ids: ["p"] },
    },
  ]);
  expect(c.closed()).toBe(false);
  c.socket.bufferedAmount++;
  hub.notice({ kind: "project", project_id: "p" });
  expect(c.closed()).toBe(true);
});
import { afterAll } from "vite-plus/test";
afterAll(() => {
  database.close();
  removeTempHome(home);
});
it("購読が無い接続へもappの通し番号を使ってpingを送る", () => {
  const hub = new WsHub(database.sqlite);
  const c = client();
  hub.add(c.socket);
  hub.ping();
  hub.receive(c.socket, { op: "subscribe", topic: "inbox" });
  hub.notice({ kind: "project", project_id: "p" });
  hub.ping();
  expect(c.sent).toEqual([
    { topic: "app", seq: 1, type: "ping", payload: {} },
    {
      topic: "inbox",
      seq: 2,
      type: "changed",
      payload: { conversation_ids: [], project_ids: ["p"] },
    },
    { topic: "app", seq: 3, type: "ping", payload: {} },
  ]);
});
it("後からappを購読してもランナーの現在の接続状態を受け取れる", () => {
  const hub = new WsHub(database.sqlite);
  hub.connection(true);
  const c = client();
  hub.add(c.socket);
  hub.receive(c.socket, { op: "subscribe", topic: "app" });
  expect(c.sent).toEqual([{ topic: "app", seq: 5, type: "runner", payload: { connected: true } }]);
});
it("ランナーの出力トークンの数を、会話の購読者へ最後の番号とともに送る", () => {
  conversation("a", 3);
  const hub = new WsHub(database.sqlite);
  const a = client();
  const other = client();
  hub.add(a.socket);
  hub.add(other.socket);
  hub.receive(a.socket, { op: "subscribe", topic: "conversation:a", after: 3 });
  hub.receive(other.socket, { op: "subscribe", topic: "conversation:other" });
  const decode = { tokens: 2149, ms: 1000, streaming: true };
  hub.notice({ kind: "output_tokens", conversation_id: "a", tokens: 2149, decode });
  expect(a.sent).toEqual([
    {
      topic: "conversation:a",
      seq: 3,
      type: "output_tokens",
      payload: { tokens: 2149, decode },
    },
  ]);
  expect(other.sent).toEqual([]);
});
it("ランナーの利用枠の知らせを、購読によらず全部の接続へ app の usage_windows で送り、会話の値の変化は会話の購読者へ changed で送る", () => {
  conversation("c1", 2);
  const hub = new WsHub(database.sqlite);
  const watching = client();
  const other = client();
  hub.add(watching.socket);
  hub.add(other.socket);
  hub.receive(watching.socket, { op: "subscribe", topic: "conversation:c1", after: 2 });
  const windows = {
    fiveHour: null,
    sevenDay: { percent: 78, resetsAt: 1_796_540_400_000 },
    observedAt: 1,
  };
  database.sqlite
    .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
    .run("usage.windows", JSON.stringify(windows));
  hub.notice({ kind: "usage_windows", windows });
  database.sqlite.prepare("DELETE FROM settings WHERE key = ?").run("usage.windows");
  hub.notice({ kind: "conversation_parts", conversation_id: "c1", parts: ["status_line"] });
  const usage = {
    topic: "app",
    seq: 1,
    type: "usage_windows",
    payload: {
      windows: { claude: windows, codex: null, "ollama-cloud": null, fireworks: null },
      agents: [],
      providers: [],
    },
  };
  expect({ watching: watching.sent, other: other.sent }).toEqual({
    watching: [
      usage,
      { topic: "conversation:c1", seq: 2, type: "changed", payload: { parts: ["status_line"] } },
    ],
    other: [usage],
  });
});

it("ランナーの schedule の知らせを、購読によらず全部の接続へ app の schedule_changed で送る", () => {
  conversation("c1", 2);
  const hub = new WsHub(database.sqlite);
  const watching = client();
  const other = client();
  hub.add(watching.socket);
  hub.add(other.socket);
  hub.receive(watching.socket, { op: "subscribe", topic: "conversation:c1", after: 2 });
  hub.notice({ kind: "schedule" });
  expect({ watching: watching.sent, other: other.sent }).toEqual({
    watching: [{ topic: "app", seq: 1, type: "schedule_changed", payload: {} }],
    other: [{ topic: "app", seq: 1, type: "schedule_changed", payload: {} }],
  });
});

it("所属が変わらない端末や設定の変更を inbox に明示する", () => {
  const hub = new WsHub(database.sqlite);
  const c = client();
  hub.add(c.socket);
  hub.receive(c.socket, { op: "subscribe", topic: "inbox" });
  hub.notice({ kind: "project", project_id: "p" }, false);
  expect(c.sent).toEqual([
    {
      topic: "inbox",
      seq: 1,
      type: "changed",
      payload: {
        conversation_ids: [],
        project_ids: ["p"],
        membership_changed: false,
      },
    },
  ]);
});

it("購読の受付は要求した接続だけに返し、応答を受けた瞬間の所属変更もその接続へ届ける", () => {
  const hub = new WsHub(database.sqlite);
  const waiting = client();
  const active = client();
  hub.add(waiting.socket);
  hub.receive(waiting.socket, { op: "subscribe", topic: "inbox" });
  active.socket.send = (data) => {
    const message: ServerMessage = JSON.parse(data);
    active.sent.push(message);
    if (message.type === "subscribed") hub.inbox([], ["p"]);
  };
  hub.add(active.socket);
  hub.receive(active.socket, { op: "subscribe", topic: "inbox", ack: true });
  const change = {
    topic: "inbox",
    seq: 2,
    type: "changed",
    payload: { conversation_ids: [], project_ids: ["p"] },
  };
  expect(active.sent).toEqual([
    { topic: "inbox", seq: 1, type: "subscribed", payload: {} },
    change,
  ]);
  expect(waiting.sent).toEqual([change]);
});

it("教訓をまとめる回の状態が変わったら設定の再読み込みを知らせる", () => {
  const hub = new WsHub(database.sqlite);
  const c = client();
  hub.add(c.socket);
  hub.receive(c.socket, { op: "subscribe", topic: "app" });
  c.sent.length = 0;
  hub.notice({ kind: "improvement_state" });
  expect(c.sent).toEqual([{ topic: "app", seq: 2, type: "settings_changed", payload: {} }]);
});

it("改善案が変わったら、改善案の購読者に changed を送り、ランナーとつなぎ直したときも送る", () => {
  const hub = new WsHub(database.sqlite);
  const c = client();
  hub.add(c.socket);
  hub.receive(c.socket, { op: "subscribe", topic: "improvements" });
  hub.notice({ kind: "improvement", improvement_id: "i1" });
  hub.connection(true);
  expect(c.sent.filter((message) => message.topic === "improvements")).toEqual([
    { topic: "improvements", seq: 1, type: "changed", payload: { improvement_ids: ["i1"] } },
    { topic: "improvements", seq: 3, type: "changed", payload: { improvement_ids: [] } },
  ]);
});

it("反映の回を閉じた知らせを受けたら、改善案の購読者に changed を送る", () => {
  const hub = new WsHub(database.sqlite);
  const c = client();
  hub.add(c.socket);
  hub.receive(c.socket, { op: "subscribe", topic: "improvements" });
  hub.notice({ kind: "improvement_apply" });
  expect(c.sent.filter((message) => message.topic === "improvements")).toEqual([
    { topic: "improvements", seq: 1, type: "changed", payload: { improvement_ids: [] } },
  ]);
});
describe("ランナーの会話の知らせから inbox の changed を出すか", () => {
  const notice = (run_state: "working" | "waiting_answer", type?: string) =>
    ({
      kind: "conversation",
      conversation_id: "a",
      project_id: "p",
      seq: 1,
      run_state,
      ...(type === undefined ? {} : { type }),
    }) as const;
  const inboxChanges = (sent: ServerMessage[]) =>
    sent.filter((message) => message.topic === "inbox").length;
  function started() {
    conversation("a", 1);
    const hub = new WsHub(database.sqlite);
    const c = client();
    hub.add(c.socket);
    hub.receive(c.socket, { op: "subscribe", topic: "inbox" });
    hub.receive(c.socket, { op: "subscribe", topic: "conversation:a", after: 1 });
    hub.notice(notice("working", "user_message"));
    c.sent.length = 0;
    return { hub, sent: c.sent };
  }

  it.each(["tool_result", "diff", "subagent_started", "subagent_ended"])(
    "状態が変わらない作業の記録 %s では出さず、会話の購読者には状態を送る",
    (type) => {
      const { hub, sent } = started();
      hub.notice(notice("working", type));
      expect({
        inbox: inboxChanges(sent),
        conversation: sent.filter((message) => message.topic === "conversation:a"),
      }).toEqual({
        inbox: 0,
        conversation: [
          {
            topic: "conversation:a",
            seq: 1,
            type: "state",
            payload: { run_state: "working", stop_reason: null, resets_at: null },
          },
        ],
      });
    },
  );

  it.each([
    ["状態が変わった作業の記録", notice("waiting_answer", "tool_use")],
    ["状態が変わらない作業の記録でない記録", notice("working", "question")],
    ["記録の種類が無い知らせ", notice("working")],
  ] as const)("%s では出す", (_name, next) => {
    const { hub, sent } = started();
    hub.notice(next);
    expect(inboxChanges(sent)).toBe(1);
  });

  it("再起動のあと初めて受けた作業の記録では出す", () => {
    conversation("a", 1);
    const hub = new WsHub(database.sqlite);
    const c = client();
    hub.add(c.socket);
    hub.receive(c.socket, { op: "subscribe", topic: "inbox" });
    hub.notice(notice("working", "tool_use"));
    expect(inboxChanges(c.sent)).toBe(1);
  });

  it.each([
    { parts: [], inbox: 0, refresh: 0 },
    { parts: ["timeline"], inbox: 0, refresh: 0 },
    { parts: ["queue"], inbox: 1, refresh: 0 },
    { parts: ["stock"], inbox: 1, refresh: 0 },
    { parts: ["draft"], inbox: 1, refresh: 0 },
    { parts: ["status_line"], inbox: 1, refresh: 0 },
    { parts: ["title"], inbox: 1, refresh: 0 },
    { parts: ["workspace"], inbox: 1, refresh: 0 },
    { parts: ["timeline", "queue"], inbox: 1, refresh: 0 },
    { parts: ["answers"], inbox: 1, refresh: 1 },
    { parts: ["threads"], inbox: 1, refresh: 1 },
    { parts: ["background_tasks"], inbox: 1, refresh: 1 },
    { parts: ["background_wait"], inbox: 1, refresh: 1 },
    { parts: ["stage"], inbox: 1, refresh: 1 },
    { parts: ["pull_requests"], inbox: 1, refresh: 1 },
    { parts: ["pull_requests", "stage"], inbox: 1, refresh: 1 },
    { parts: ["merge"], inbox: 1, refresh: 1 },
    { parts: ["timeline", "stage"], inbox: 1, refresh: 1 },
  ] as const)(
    "parts が $parts の知らせでは inbox の changed を $inbox 回出し、通知を $refresh 回再計算し、会話の購読者には changed を送る",
    ({ parts, inbox, refresh }) => {
      const conversationParts = (values: readonly string[]) =>
        values.includes("pull_requests") && !values.includes("stage")
          ? [...values, "stage"]
          : [...values];
      conversation("a", 1);
      let loadCalls = 0;
      const repository: InboxRepositoryPort = {
        load: () => {
          loadCalls += 1;
          return ok({ projects: [] });
        },
        loadSwitcher: () =>
          ok({ snapshot: { projects: [] }, workspaces: [], conversations: new Map() }),
        loadDoneWork: () => ok(new Map()),
      };
      const hub = new WsHub(database.sqlite, {
        inbox: { repository, resetTime: () => "" },
        now: () => 1000,
        id: () => "n",
      });
      const c = client();
      hub.add(c.socket);
      hub.receive(c.socket, { op: "subscribe", topic: "inbox" });
      hub.receive(c.socket, { op: "subscribe", topic: "conversation:a", after: 1 });
      hub.notice({ kind: "conversation_parts", conversation_id: "a", parts: [...parts] });
      expect({
        inbox: inboxChanges(c.sent),
        refresh: loadCalls,
        conversation: c.sent.filter((message) => message.topic === "conversation:a"),
      }).toEqual({
        inbox,
        refresh,
        conversation: [
          {
            topic: "conversation:a",
            seq: 1,
            type: "changed",
            payload: {
              parts: conversationParts(parts),
            },
          },
        ],
      });
    },
  );
});
function hubWithPlacement(placement: RowPlacement | null) {
  let loadCalls = 0;
  const repository: InboxRepositoryPort = {
    load: () => {
      loadCalls += 1;
      return ok({ projects: [] });
    },
    loadSwitcher: () =>
      ok({ snapshot: { projects: [] }, workspaces: [], conversations: new Map() }),
    loadDoneWork: () => ok(new Map()),
    loadPlacement: () => ok(placement === null ? null : { projectId: "p", placement }),
  };
  const hub = new WsHub(database.sqlite, {
    inbox: { repository, resetTime: () => "" },
    now: () => 1000,
    id: () => "n",
  });
  return { hub, loadCalls: () => loadCalls };
}
it.each([
  ["区分が working", { section: "working", reason: "working" } as RowPlacement, 0],
  ["一覧に行が無い", null, 0],
  ["実行中でない", { section: "instruction", reason: "turn_ended" } as RowPlacement, 1],
] as const)(
  "会話の既読が進んだとき、%sの会話では一覧の変化を %d 回配り、通知を再計算しない",
  (_label, placement, inbox) => {
    conversation("read", 1);
    const { hub, loadCalls } = hubWithPlacement(placement);
    const c = client();
    hub.add(c.socket);
    hub.receive(c.socket, { op: "subscribe", topic: "inbox" });
    hub.receive(c.socket, { op: "subscribe", topic: "conversation:read", after: 1 });
    c.sent.length = 0;

    hub.conversationRead("read");

    expect({
      inbox: c.sent.filter((message) => message.topic === "inbox"),
      loadCalls: loadCalls(),
    }).toEqual({
      inbox:
        inbox === 0
          ? []
          : [
              {
                topic: "inbox",
                seq: expect.any(Number),
                type: "changed",
                payload: { conversation_ids: ["read"], project_ids: ["p"] },
              },
            ],
      loadCalls: 0,
    });
  },
);
it.each([
  ["取得に失敗した", () => err({ code: "internal" as const, message: "失敗" })],
  ["取得の口が無い", undefined],
] as const)(
  "会話の既読が進んだとき、区分を%s場合は一覧の変化を配り、通知を再計算しない",
  (_label, loadPlacement) => {
    conversation("read", 1);
    let loadCalls = 0;
    const repository: InboxRepositoryPort = {
      load: () => {
        loadCalls += 1;
        return ok({ projects: [] });
      },
      loadSwitcher: () =>
        ok({ snapshot: { projects: [] }, workspaces: [], conversations: new Map() }),
      loadDoneWork: () => ok(new Map()),
      ...(loadPlacement === undefined ? {} : { loadPlacement }),
    };
    const hub = new WsHub(database.sqlite, {
      inbox: { repository, resetTime: () => "" },
      now: () => 1000,
      id: () => "n",
    });
    const c = client();
    hub.add(c.socket);
    hub.receive(c.socket, { op: "subscribe", topic: "inbox" });
    c.sent.length = 0;

    hub.conversationRead("read");

    expect({
      inbox: c.sent.filter((message) => message.topic === "inbox"),
      loadCalls,
    }).toEqual({
      inbox: [
        {
          topic: "inbox",
          seq: expect.any(Number),
          type: "changed",
          payload: { conversation_ids: ["read"], project_ids: ["p"] },
        },
      ],
      loadCalls: 0,
    });
  },
);
it("スレッドの既読が進むと、親の会話の変化と一覧の変化を配り、通知を再計算しない", () => {
  conversation("parent", 3);
  const { hub, loadCalls } = hubWithPlacement({ section: "working", reason: "working" });
  const c = client();
  hub.add(c.socket);
  hub.receive(c.socket, { op: "subscribe", topic: "inbox" });
  hub.receive(c.socket, { op: "subscribe", topic: "conversation:parent", after: 3 });
  c.sent.length = 0;

  hub.threadRead("parent");

  expect({ sent: c.sent, loadCalls: loadCalls() }).toEqual({
    sent: [
      {
        topic: "conversation:parent",
        seq: 3,
        type: "changed",
        payload: { parts: ["threads"] },
      },
      {
        topic: "inbox",
        seq: expect.any(Number),
        type: "changed",
        payload: { conversation_ids: ["parent"], project_ids: ["p"] },
      },
    ],
    loadCalls: 0,
  });
});

it("ランナーとつなぎ直したときは、会話の購読者へ詳細を取り直す空の parts の changed を送る", () => {
  conversation("c1", 2);
  const hub = new WsHub(database.sqlite);
  const c = client();
  hub.add(c.socket);
  hub.receive(c.socket, { op: "subscribe", topic: "conversation:c1", after: 2 });
  c.sent.length = 0;
  hub.connection(true);
  expect(c.sent.filter((message) => message.topic === "conversation:c1")).toEqual([
    { topic: "conversation:c1", seq: 2, type: "changed", payload: { parts: [] } },
  ]);
});

it("ブラウザをつないだままランナーを再起動すると、購読していない接続にも消去後の月枠と Fireworks の利用枠を送る", () => {
  const hub = new WsHub(database.sqlite);
  const c = client();
  hub.add(c.socket);
  const cloud = {
    fiveHour: null,
    sevenDay: null,
    monthly: { percent: 27.5, resetsAt: 1000 },
    observedAt: 1,
  };
  const fireworks = {
    fiveHour: { percent: 2, resetsAt: 100 },
    sevenDay: null,
    monthly: { percent: 43, resetsAt: 200 },
    observedAt: 1,
  };
  const insert = database.sqlite.prepare("INSERT INTO settings(key,value) VALUES (?,?)");
  insert.run("usage.windows.ollama-cloud", JSON.stringify(cloud));
  insert.run("usage.windows.fireworks", JSON.stringify(fireworks));
  hub.connection(true);
  hub.connection(false);
  database.sqlite.exec(
    "DELETE FROM settings WHERE key IN ('usage.windows.ollama-cloud', 'usage.windows.fireworks')",
  );
  hub.connection(true);
  expect(c.sent.filter((m) => m.type === "usage_windows").map((m) => m.payload)).toEqual(
    [
      { cloud, fireworks },
      { cloud: null, fireworks: null },
    ].map((value) => ({
      windows: {
        claude: null,
        codex: null,
        "ollama-cloud": value.cloud,
        fireworks: value.fireworks,
      },
      agents: [],
      providers: [],
    })),
  );
});

it("全体設定の接続先変更で継承中の枠を配信し、同じ設定の保存では送り直さない", () => {
  database.sqlite.exec(
    "INSERT INTO projects(id,name,path,default_branch,workspace_id) VALUES ('p','project','/tmp','main','w')",
  );
  const hub = new WsHub(database.sqlite);
  const c = client();
  hub.add(c.socket);
  try {
    database.sqlite
      .prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('default_api_provider',?)")
      .run(JSON.stringify("ollama-cloud"));
    hub.settingsChanged();
    hub.settingsChanged();
    expect(c.sent.filter((m) => m.type === "usage_windows").map((m) => m.payload)).toEqual([
      {
        windows: { claude: null, codex: null, "ollama-cloud": null, fireworks: null },
        agents: [],
        providers: ["ollama-cloud"],
      },
    ]);
  } finally {
    database.sqlite.exec(
      "DELETE FROM projects WHERE id='p'; DELETE FROM settings WHERE key='default_api_provider'",
    );
  }
});

it("購読で送るツールの結果には本文を含めず、表示する行数を入れる", () => {
  database.sqlite
    .prepare(
      "INSERT INTO conversations (id, project_id, kind, cwd, run_state, last_seq) VALUES ('t', 'p', 'chat', '/tmp', 'idle', 1)",
    )
    .run();
  const content = "一行目\n\n三行目\n";
  database.sqlite
    .prepare(
      "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES ('t', 1, 'tool_result', ?, 1)",
    )
    .run(
      JSON.stringify({
        tool_use_id: "u",
        is_error: false,
        content,
        truncated: false,
        bytes: Buffer.byteLength(content),
      }),
    );
  const hub = new WsHub(database.sqlite);
  const c = client();
  hub.add(c.socket);
  hub.receive(c.socket, { op: "subscribe", topic: "conversation:t" });
  expect(c.sent).toEqual([
    {
      topic: "conversation:t",
      seq: 1,
      type: "event",
      payload: {
        conversation_id: "t",
        seq: 1,
        type: "tool_result",
        payload: {
          tool_use_id: "u",
          is_error: false,
          lines: 2,
          truncated: false,
          bytes: Buffer.byteLength(content),
        },
        sdk_uuid: null,
        created_at: 1,
      },
    },
  ]);
});

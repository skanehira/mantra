import { expect, it } from "vite-plus/test";
import { ConversationApiError, createConversationApi } from "./api";

it("会話APIがJSONでない404を返しても、画面へ見つからないことを返す", async () => {
  const api = createConversationApi(async () => new Response("404 Not Found", { status: 404 }));
  await expect(api.get("missing")).rejects.toEqual(
    new ConversationApiError(
      404,
      "not_found",
      "開いた対象が見つかりません。一覧から選び直してください。",
    ),
  );
});

const snapshotBase = {
  conversation: {
    id: "c1",
    projectId: "p1",
    projectName: "P",
    kind: "chat",
    parentConversationId: null,
    title: "題名",
    agent: "claude",
    apiProvider: null,
    cwd: "/project",
    worktree: null,
    runState: "idle",
    stopReason: null,
    resetsAt: null,
    lastSeq: 0,
    lastReadSeq: 0,
    lastPosition: null,
    closedAt: null,
  },
  draft: null,
  queue: [],
  pendingAnswers: null,
  pendingPermission: null,
  backgroundWait: null,
};

it("会話の状態の応答の merge と prMerge が契約に合わない形のとき、その項目を null として読み込みに成功する", async () => {
  const api = createConversationApi(async () =>
    Response.json({
      ...snapshotBase,
      merge: { state: "unknown" },
      prMerge: { state: "unknown", number: "1" },
    }),
  );
  const snapshot = await api.get("c1");
  expect({ merge: snapshot.merge, prMerge: snapshot.prMerge }).toEqual({
    merge: null,
    prMerge: null,
  });
});

it("会話の状態の応答の merge と prMerge が契約に合う形のとき、その値をそのまま保つ", async () => {
  const merge = { state: "merging", startedAt: 88000, phase: "closing_issues", issue: 519 };
  const prMerge = { state: "waiting_ci", number: 12, reason: null, cause: null };
  const api = createConversationApi(async () => Response.json({ ...snapshotBase, merge, prMerge }));
  const snapshot = await api.get("c1");
  expect({ merge: snapshot.merge, prMerge: snapshot.prMerge }).toEqual({ merge, prMerge });
});

it("会話の状態の応答に merge と prMerge が無くても読み込みに成功し、null として扱う", async () => {
  const api = createConversationApi(async () => Response.json(snapshotBase));
  const snapshot = await api.get("c1");
  expect({ merge: snapshot.merge, prMerge: snapshot.prMerge }).toEqual({
    merge: null,
    prMerge: null,
  });
});

it("質問のキャンセルは本文なしで POST /api/conversations/:id/questions/cancel に送る", async () => {
  const requests: { path: string; method: string | undefined; body: unknown }[] = [];
  const api = createConversationApi(async (path, init) => {
    if (typeof path !== "string")
      throw new Error("質問のキャンセルの URL が文字列ではありません。");
    requests.push({ path, method: init?.method, body: init?.body });
    return Response.json({ runState: "stopped" }, { status: 202 });
  });
  expect(await api.cancelQuestion("c1")).toEqual({ runState: "stopped" });
  expect(requests).toEqual([
    {
      path: "/api/conversations/c1/questions/cancel",
      method: "POST",
      body: undefined,
    },
  ]);
});

it("回答の送信では確認した質問の番号と回答内容を送る", async () => {
  const requests: { path: string; method: string | undefined; body: unknown }[] = [];
  const api = createConversationApi(async (path, init) => {
    if (typeof path !== "string" || typeof init?.body !== "string")
      throw new Error("回答の送信に JSON のリクエスト本文がありません。");
    requests.push({ path, method: init.method, body: JSON.parse(init.body) });
    return Response.json({ result: "answered" }, { status: 202 });
  });

  const confirmedAnswers = { "0": { choices: ["A"], text: null } };
  expect(
    await api.sendAnswers("c1", { questionSeq: 9, confirmUnanswered: true, confirmedAnswers }),
  ).toEqual({ result: "answered" });
  expect(requests).toEqual([
    {
      path: "/api/conversations/c1/answers/send",
      method: "POST",
      body: { questionSeq: 9, confirmUnanswered: true, confirmedAnswers },
    },
  ]);
});

it.each([
  { worktree: true, kind: "new_worktree" },
  { worktree: false, kind: "project" },
])(
  "会話を始めるときは、worktree を作るか ($worktree) を作業場所の種類 $kind にして送る",
  async ({ worktree, kind }) => {
    const requests: { path: string; method: string | undefined; body: unknown }[] = [];
    const conversation = { id: "c1" };
    const api = createConversationApi(async (path, init) => {
      if (typeof path !== "string" || typeof init?.body !== "string")
        throw new Error("会話を始める要求に JSON のリクエスト本文がありません。");
      requests.push({ path, method: init.method, body: JSON.parse(init.body) });
      return Response.json({ conversation }, { status: 201 });
    });

    expect(await api.start("p1", worktree)).toEqual({ conversation });
    expect(requests).toEqual([
      {
        path: "/api/conversations",
        method: "POST",
        body: { projectId: "p1", workspace: { kind } },
      },
    ]);
  },
);

it("ディレクトリの中身は、探すディレクトリを path のクエリに入れて問い合わせ、応答の項目をそのまま返す", async () => {
  const paths: string[] = [];
  const listing = {
    entries: [{ name: "shop web", directory: true }],
    truncated: false,
    status: "listed",
  };
  const api = createConversationApi(async (path) => {
    if (typeof path !== "string") throw new Error("問い合わせ先が文字列ではありません。");
    paths.push(path);
    return Response.json(listing);
  });
  expect({ listing: await api.directory("c1", "~/src/my dir/"), paths }).toEqual({
    listing,
    paths: ["/api/conversations/c1/directory?path=~%2Fsrc%2Fmy%20dir%2F"],
  });
});

it.each([
  ["17", { deliveredSeq: 17 }],
  [null, {}],
] as const)("公開送信の受付番号ヘッダーを読み取る（%s）", async (header, receipt) => {
  const body = { result: "delivered", queueItem: null };
  const api = createConversationApi(async () =>
    Response.json(body, {
      status: 202,
      headers: header === null ? undefined : { "X-Mantra-Message-Seq": header },
    }),
  );
  expect(
    await api.send("c1", { text: "確かめて", images: [], mode: "send", clientMessageId: "c" }),
  ).toEqual({ ...body, ...receipt });
});

it("履歴を読むときは詳細の末尾までの記録をページごとに読み、中止の合図を渡す", async () => {
  const paths: string[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const event = (seq: number) => ({
    seq,
    createdAt: seq,
    type: "assistant_text" as const,
    payload: { text: `発言${seq}`, parent_tool_use_id: null },
  });
  const api = createConversationApi(async (path, init) => {
    if (typeof path !== "string") throw new Error("履歴のURLが文字列ではありません。");
    paths.push(path);
    signals.push(init?.signal ?? undefined);
    if (path === "/api/conversations/c1")
      return Response.json({ conversation: { cwd: "/project", lastSeq: 3 } });
    if (path === "/api/conversations/c1/events?after=0&limit=2000")
      return Response.json({ events: [event(1), event(2)], hasMore: true });
    if (path === "/api/conversations/c1/events?after=2&limit=2000")
      return Response.json({ events: [event(3), event(4)], hasMore: false });
    throw new Error("Unexpected route " + path);
  });
  const abort = new AbortController();
  expect(await api.preview("c1", abort.signal)).toEqual({
    id: "c1",
    cwd: "/project",
    events: [event(1), event(2), event(3)],
  });
  expect(paths).toEqual([
    "/api/conversations/c1",
    "/api/conversations/c1/events?after=0&limit=2000",
    "/api/conversations/c1/events?after=2&limit=2000",
  ]);
  expect(signals.every((signal) => signal === abort.signal)).toBe(true);
});

it("取り消し可否と受付番号をHTTPの応答と取り消し要求で使う", async () => {
  const paths: string[] = [];
  const api = createConversationApi(async (path) => {
    if (typeof path !== "string") throw new Error("取り消しのURLが文字列ではありません。");
    paths.push(path);
    if (path.includes("/retract")) return Response.json({ draft: null });
    return Response.json(
      { result: "delivered", queueItem: null },
      {
        status: 202,
        headers: { "X-Mantra-Message-Seq": "17", "X-Mantra-Message-Retractable": "false" },
      },
    );
  });
  expect(
    await api.send("c1", { text: "確認して", images: [], mode: "send", clientMessageId: "tab" }),
  ).toEqual({ result: "delivered", queueItem: null, deliveredSeq: 17, retractable: false });
  await api.retract("c1", "tab", 17);
  await api.retract("c1", "tab");
  expect(paths.slice(1)).toEqual([
    "/api/conversations/c1/messages/tab/retract?seq=17",
    "/api/conversations/c1/messages/tab/retract",
  ]);
});

it.each([
  { date: "Mon, 01 Jan 2024 00:00:00 GMT", timing: { responseDate: 1704067200000 } },
  { date: null, timing: {} },
  { date: "unknown", timing: {} },
])(
  "番号のない受付でもHTTP Dateが読めるときだけサーバー側の時刻を渡す（$date）",
  async ({ date, timing }) => {
    const body = { result: "delivered", queueItem: null };
    const api = createConversationApi(async () =>
      Response.json(body, {
        status: 202,
        headers: date === null ? undefined : { Date: date },
      }),
    );
    expect(
      await api.send("c1", { text: "確かめて", images: [], mode: "send", clientMessageId: "c" }),
    ).toEqual({ ...body, ...timing });
  },
);

it("コマンドの停止と出力の API を呼び、応答を返す", async () => {
  const requests: { path: string; method: string | undefined }[] = [];
  const api = createConversationApi(async (path, init) => {
    if (typeof path !== "string") throw new Error("要求先が文字列ではありません。");
    requests.push({ path, method: init?.method });
    return path.endsWith("/stop")
      ? Response.json({ stopped: true }, { status: 202 })
      : Response.json({ output: "出力", total_bytes: 12, truncated: true });
  });
  expect({
    stopped: await api.stopBackgroundTask("c1", "task/1"),
    output: await api.backgroundTaskOutput("c1", "task/1"),
    requests,
  }).toEqual({
    stopped: { stopped: true },
    output: { output: "出力", total_bytes: 12, truncated: true },
    requests: [
      { path: "/api/conversations/c1/background-tasks/task%2F1/stop", method: "POST" },
      { path: "/api/conversations/c1/background-tasks/task%2F1/output", method: "GET" },
    ],
  });
});

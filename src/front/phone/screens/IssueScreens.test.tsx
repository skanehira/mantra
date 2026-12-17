import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { DesignResponse } from "../../../shared/api/design";
import type { PrResponse } from "../../../shared/api/pr";
import type { ServerMessage } from "../../../shared/ws";
import { ConversationApiError } from "../../lib/conversation/api";
import { deferred } from "../../deferred.test-support";
import { base, check, file } from "../../pages/issue/pr.test-support";
import { createDesignApi } from "../../pages/issue/design-api";
import { createPrApi } from "../../pages/issue/pr-api";
import { IssueApiError } from "../../pages/issue/issue-api";
import { issueApi, issueView } from "../../pages/issue/issue.test-support";
import { appServices, openPhone } from "../app.test-support";
import { createHistoryNavigation } from "../routes";
import type { PhoneServices } from "../PhoneApp";
import {
  assistantText,
  conversationFixture,
  createMemoryNavigation,
  memoryWindow,
  snapshot,
  tapLink,
} from "../phone.test-support";

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => cleanup());

const design: DesignResponse = {
  issueId: "i1",
  state: "design_review",
  status: "reviewing",
  policy: "在庫を先に確保する。",
  checks: ["期限は 30 分でよいですか?"],
  files: [
    {
      path: "docs/stock.md",
      status: "modified",
      binary: false,
      hunks: [
        {
          oldStart: 7,
          newStart: 7,
          oldLines: 1,
          newLines: 1,
          lines: [
            { kind: "del", text: "出荷時に減らす", oldNo: 7, newNo: null },
            { kind: "add", text: "予約時に確保する", oldNo: null, newNo: 7 },
          ],
        },
      ],
    },
  ],
  reflection: { mode: "direct", failure: null, prUrl: null, reflectedCommit: null, carried: false },
  conflict: null,
  designConversationId: "design-1",
  submittedAt: 123,
  headCommit: "a".repeat(40),
  unsentInstructionCount: 0,
};

function reviewing() {
  return appServices("/issues/i1", {
    issues: {
      get: vi.fn(async () => issueView({ id: "i1", state: "design_review" })),
      project: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      confirm: vi.fn(),
    },
    design: {
      get: vi.fn(async () => design),
      approve: vi.fn(async () => ({ status: "reflecting" as const })),
      reject: vi.fn(async () => ({ deliveredStockIds: [] })),
    },
  });
}

it("（US-050）設計レビューで指摘を書いて「差し戻す」を押すと、書いた指摘で差し戻しを送り、一覧へ戻る", async () => {
  const { services } = reviewing();
  await openPhone(services);

  fireEvent.click(await screen.findByRole("button", { name: "指摘を書いて差し戻す" }));
  fireEvent.change(screen.getByRole("textbox", { name: "差し戻す指摘" }), {
    target: { value: "期限を 1 時間にしてください" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "差し戻す" }));
  });

  expect(vi.mocked(services.design.reject).mock.calls).toEqual([
    ["i1", "期限を 1 時間にしてください", null],
  ]);
  expect(services.navigation.current()).toBe("/");
});

it("（US-029）一覧から検索とプロジェクトを経て開いた設計レビューで「承認する」を押すと、承認を送って一覧に着き、ブラウザの戻るでも積んだ画面へ戻らない", async () => {
  const { services } = reviewing();
  const navigation = createMemoryNavigation("/");
  navigation.open("/search?q=%E5%9C%A8%E5%BA%AB");
  navigation.open("/projects/p1");
  navigation.open("/issues/i1/design");
  services.navigation = navigation;
  await openPhone(services);
  await act(async () => {
    fireEvent.click(await screen.findByRole("button", { name: "承認する" }));
  });
  const arrived = navigation.current();

  await act(async () => navigation.browserBack());

  expect(vi.mocked(services.design.approve).mock.calls).toEqual([["i1", "a".repeat(40)]]);
  expect({ arrived, afterBack: navigation.current() }).toEqual({ arrived: "/", afterBack: "/" });
});

it("設計の承認が断られると、設計レビューに留まって「承認できませんでした: <サーバーの文>」を出す", async () => {
  const { services } = reviewing();
  vi.mocked(services.design.approve).mockRejectedValue(
    new Error("表示した後に設計が変わりました。読み直してから承認してください"),
  );
  await openPhone(services);

  await act(async () => {
    fireEvent.click(await screen.findByRole("button", { name: "承認する" }));
  });

  expect(vi.mocked(services.design.approve).mock.calls).toEqual([["i1", "a".repeat(40)]]);
  expect(screen.getByRole("alert").textContent).toBe(
    "承認できませんでした: 表示した後に設計が変わりました。読み直してから承認してください",
  );
  expect(services.navigation.current()).toBe("/issues/i1");
});

it("（US-081）設計書の差分の行を選んで指示を書くと、設計の会話のストックに行の引用で入る", async () => {
  const { services, conversation } = reviewing();
  await openPhone(services);
  fireEvent.click(await screen.findByRole("button", { name: /docs\/stock\.md/ }));

  const line = screen.getByText("予約時に確保する");
  const range = document.createRange();
  range.setStart(line.firstChild!, 2);
  range.setEnd(line.firstChild!, 4);
  document.getSelection()!.removeAllRanges();
  document.getSelection()!.addRange(range);
  fireEvent.click(await screen.findByRole("button", { name: "指示" }));
  fireEvent.change(screen.getByRole("textbox", { name: "指示" }), {
    target: { value: "確保の期限も書いてください" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "ストックする" }));
  });

  expect(conversation.stockApi.add.mock.calls).toEqual([
    [
      "design-1",
      {
        kind: "instruction",
        text: "確保の期限も書いてください",
        quote: {
          kind: "design_diff",
          mode: "line",
          path: "docs/stock.md",
          text: "予約時に確保する",
          start: { line: 7, row: { side: "new", line: 7 }, col: 0 },
          end: { line: 7, row: { side: "new", line: 7 }, col: 8 },
        },
      },
    ],
  ]);
});

it("（US-081）設計書の差分が 2 つのファイルにまたがるとき、2 つ目のファイルの行を選んで指示を書くと、そのファイルのパスと行の引用でストックに入る", async () => {
  const { services, conversation } = reviewing();
  vi.mocked(services.design.get).mockResolvedValue({
    ...design,
    files: [
      ...design.files,
      {
        path: "docs/order.md",
        status: "modified",
        binary: false,
        hunks: [
          {
            oldStart: 3,
            newStart: 3,
            oldLines: 0,
            newLines: 1,
            lines: [{ kind: "add", text: "注文を確定する", oldNo: null, newNo: 3 }],
          },
        ],
      },
    ],
  });
  await openPhone(services);
  fireEvent.click(await screen.findByRole("button", { name: /docs\/order\.md/ }));

  const line = screen.getByText("注文を確定する");
  const range = document.createRange();
  range.setStart(line.firstChild!, 0);
  range.setEnd(line.firstChild!, 2);
  document.getSelection()!.removeAllRanges();
  document.getSelection()!.addRange(range);
  fireEvent.click(await screen.findByRole("button", { name: "指示" }));
  fireEvent.change(screen.getByRole("textbox", { name: "指示" }), {
    target: { value: "確定の条件を書いてください" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "ストックする" }));
  });

  expect(conversation.stockApi.add.mock.calls).toEqual([
    [
      "design-1",
      {
        kind: "instruction",
        text: "確定の条件を書いてください",
        quote: {
          kind: "design_diff",
          mode: "line",
          path: "docs/order.md",
          text: "注文を確定する",
          start: { line: 3, row: { side: "new", line: 3 }, col: 0 },
          end: { line: 3, row: { side: "new", line: 3 }, col: 7 },
        },
      },
    ],
  ]);
});

it("（US-081）PR の確認を開くと、PR の番号と題名、CI の状況、変更したファイルが出て、ファイルを押すと差分を読める", async () => {
  const pr: PrResponse = {
    ...base,
    issueId: "i1",
    checks: [check("test", "success"), check("e2e", "running")],
    files: [file],
  };
  const { services } = appServices("/issues/i1/diff", {
    issues: {
      get: vi.fn(async () =>
        issueView({ id: "i1", state: "stopped", stopReason: "merge_confirm" }),
      ),
      project: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      confirm: vi.fn(),
    },
    pr: { get: vi.fn(async () => pr), allowMerge: vi.fn() },
  });
  await openPhone(services);

  const main = await screen.findByRole("main");
  expect(
    within(main).getByRole("heading", { name: "PR #128 予約カレンダーに祝日を表示する" }),
  ).toBeTruthy();
  expect(within(main).getByRole("list", { name: "CI" }).textContent).toBe("test成功e2e実行中");
  fireEvent.click(within(main).getByRole("button", { name: "src/calendar/holiday.ts +2 −1" }));
  expect([...main.querySelectorAll("[data-quote-line]")].map((line) => line.textContent)).toEqual([
    "const days = fetchHolidays()",
    "const days = fetchHolidays(year)",
    "",
    "return days",
  ]);
});

it.each([
  {
    label: "差分が大きすぎて GitHub が差分を返さないと、ファイルの一覧と取得できない旨を出す",
    issue: { state: "stopped", stopReason: "merge_confirm" },
    usesGithub: true,
    pr: { ...base, issueId: "i1", diffTooLarge: true, files: [{ ...file, hunks: [] }] },
    shown: [
      "PR #128 予約カレンダーに祝日を表示する",
      "CI の検査はありません",
      "差分が大きすぎて GitHub から取得できません。PC のターミナルで確かめてください",
      "src/calendar/holiday.ts +2 −1",
    ],
  },
  {
    label: "GitHub を使わないプロジェクトで merge 済みなら、会話の差分で見られる旨を出す",
    issue: { state: "done" },
    usesGithub: false,
    pr: { ...base, issueId: "i1", source: "none", pr: null, waitingMergeConfirm: false },
    shown: ["merge 済みです。変更は会話の差分で見られます"],
  },
  {
    label: "PR も実装のブランチも無いときにプロジェクトを読めないと、読めなかった理由を出す",
    issue: { state: "implementing" },
    usesGithub: null,
    pr: { ...base, issueId: "i1", source: "none", pr: null, waitingMergeConfirm: false },
    shown: ["プロジェクトを読めませんでした"],
  },
] as const)("PR の確認で、$label", async ({ issue, usesGithub, pr, shown }) => {
  const { services } = appServices("/issues/i1/diff", {
    issues: {
      get: vi.fn(async () => issueView({ id: "i1", ...issue })),
      project: vi.fn(async (id: string) => {
        if (usesGithub === null) throw new Error("プロジェクトを読めませんでした");
        return { ...(await issueApi(issueView()).project(id)), usesGithub };
      }),
      create: vi.fn(),
      update: vi.fn(),
      confirm: vi.fn(),
    },
    pr: { get: vi.fn(async () => pr as PrResponse), allowMerge: vi.fn() },
  });
  await openPhone(services);

  const main = await screen.findByRole("main");
  await waitFor(() =>
    expect([...main.querySelectorAll("h2, p, li")].map((element) => element.textContent)).toEqual(
      shown,
    ),
  );
});

function waitingMerge() {
  const pr: PrResponse = { ...base, issueId: "i1", implConversationId: "impl-1", files: [file] };
  return appServices("/issues/i1/diff", {
    issues: {
      get: vi.fn(async () =>
        issueView({ id: "i1", state: "stopped", stopReason: "merge_confirm" }),
      ),
      project: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      confirm: vi.fn(),
    },
    pr: {
      get: vi.fn(async () => pr),
      allowMerge: vi.fn(async () => ({ state: "implementing" as const })),
    },
  });
}

function selectAcross(from: string, to: string) {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const nodes: Node[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node);
  const start = nodes.find((node) => node.textContent === from)!;
  const end = nodes.find((node) => node.textContent === to)!;
  const range = document.createRange();
  range.setStart(start, 0);
  range.setEnd(end, end.textContent!.length);
  document.getSelection()!.removeAllRanges();
  document.getSelection()!.addRange(range);
}

function issueUpdate(services: PhoneServices) {
  let changed = () => {};
  services.watchIssue = (_id, receive) => {
    changed = receive;
    return () => {};
  };
  return () => act(async () => changed());
}

async function askAboutLine(path: RegExp | null, line: string) {
  if (path) fireEvent.click(screen.getByRole("button", { name: path }));
  selectAcross(line, line);
  act(() => {
    document.dispatchEvent(new Event("selectionchange"));
  });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "質問" })));
}

function assignedConversation() {
  const { services, conversation } = appServices(
    "/issues/i1/conversation",
    {},
    conversationFixture(snapshot({ id: "c1", kind: "impl" }), [assistantText(1, "在庫")]),
  );
  vi.mocked(services.issues.get).mockResolvedValue(
    issueView({
      id: "i1",
      state: "implementing",
      conversations: [{ id: "c1", kind: "impl", runState: "idle" }],
    }),
  );
  return { services, conversation };
}

const staleNotice = "再読み込みに失敗しました。前の内容を表示しています";
const draftChange = {
  type: "changed",
  topic: "conversation:c1",
  seq: 0,
  payload: { parts: ["draft"] },
} satisfies ServerMessage;
const stateChange = {
  type: "state",
  topic: "conversation:c1",
  seq: 1,
  payload: { run_state: "idle", stop_reason: null, resets_at: null },
} satisfies ServerMessage;

it("担当会話の更新と issue の読み直しが失敗したら案内を一つ出し、両方が回復するまで入力と引用を保つ", async () => {
  const { services, conversation } = assignedConversation();
  const changed = issueUpdate(services);
  await openPhone(services);
  await askAboutLine(null, "在庫");
  fireEvent.change(screen.getByRole("textbox", { name: "質問" }), {
    target: { value: "期限は？" },
  });
  const store = services.conversations.store("c1");
  conversation.api.get.mockRejectedValueOnce(new Error("会話を読めません"));
  await act(async () => store.receive(draftChange));
  expect(screen.getByText(staleNotice)).toBeVisible();

  vi.mocked(services.issues.get).mockRejectedValueOnce(new Error("issue を読めません"));
  await changed();
  expect(screen.getByText(staleNotice)).toBeVisible();
  await act(async () => store.receive(stateChange));
  expect(screen.getByText(staleNotice)).toBeVisible();
  conversation.api.get.mockRejectedValueOnce(new Error("会話を読めません"));
  await act(async () => store.receive(stateChange));
  await changed();
  expect(screen.getByText(staleNotice)).toBeVisible();
  await act(async () => store.receive(draftChange));

  expect(screen.queryByText(staleNotice)).toBeNull();
  const sheet = within(screen.getByRole("dialog", { name: "質問" }));
  expect(sheet.getByRole("textbox")).toHaveValue("期限は？");
  expect(sheet.getByText("在庫")).toBeVisible();
});

it("担当会話の再同期で記録を読めなかった場合、詳細だけの回復と前回の記録の到着では案内を消さない", async () => {
  const { services, conversation } = assignedConversation();
  await openPhone(services);
  const store = services.conversations.store("c1");
  const earlier = deferred<Awaited<ReturnType<typeof conversation.api.events>>>();
  conversation.api.events
    .mockReturnValueOnce(earlier.promise)
    .mockRejectedValueOnce(new Error("記録を読めません"));
  await act(async () => {
    const first = store.load();
    await expect(store.load()).rejects.toThrow("記録を読めません");
    store.receive(stateChange);
    earlier.resolve({ events: [], lastSeq: 1, hasMore: false });
    await first;
  });

  expect(screen.getByText(staleNotice)).toBeVisible();
  await act(async () => store.receive());
  expect(screen.queryByText(staleNotice)).toBeNull();
  expect(screen.getByText("在庫")).toBeVisible();
});

it("担当会話の再同期で詳細を読めなかった場合、古い詳細の成功では案内が消えず、回復後も古い失敗で開き直さない", async () => {
  const { services, conversation } = assignedConversation();
  await openPhone(services);
  const store = services.conversations.store("c1");
  const earlier = deferred<ReturnType<typeof snapshot>>();
  conversation.api.get
    .mockReturnValueOnce(earlier.promise)
    .mockRejectedValueOnce(new Error("詳細を読めません"));
  await act(async () => {
    store.receive(draftChange);
    await expect(store.load()).rejects.toThrow("詳細を読めません");
    earlier.resolve(snapshot({ kind: "impl" }));
  });
  expect(screen.getByText(staleNotice)).toBeVisible();

  const lateFailure = deferred<never>();
  conversation.api.get.mockReturnValueOnce(lateFailure.promise);
  await act(async () => {
    store.receive(draftChange);
    await store.load();
    lateFailure.reject(new ConversationApiError(404, "not_found", "会話がありません"));
  });
  expect(screen.getByText("在庫")).toBeVisible();
  expect(screen.queryByText(staleNotice)).toBeNull();
});

it("担当会話の再同期で詳細に失敗したら、詳細が先に回復しても記録の最終ページを取り込むまで知らせる", async () => {
  const { services, conversation } = assignedConversation();
  await openPhone(services);
  await askAboutLine(null, "在庫");
  fireEvent.change(screen.getByRole("textbox", { name: "質問" }), {
    target: { value: "期限は？" },
  });
  const store = services.conversations.store("c1");
  const last = deferred<Awaited<ReturnType<typeof conversation.api.events>>>();
  conversation.api.get
    .mockRejectedValueOnce(new Error("詳細を読めません"))
    .mockResolvedValue(snapshot({ kind: "impl", lastSeq: 3 }));
  conversation.api.events
    .mockResolvedValueOnce({
      events: [assistantText(2, "送信済みです")],
      lastSeq: 3,
      hasMore: true,
    })
    .mockReturnValueOnce(last.promise);
  await act(async () => store.receive());
  expect(screen.getByText(staleNotice)).toBeVisible();
  await act(async () => store.receive(draftChange));
  expect(screen.getByText(staleNotice)).toBeVisible();
  await act(async () =>
    last.resolve({
      events: [assistantText(3, "期限は明日です")],
      lastSeq: 3,
      hasMore: false,
    }),
  );
  expect(screen.getByText("送信済みです")).toBeVisible();
  expect(screen.getByText("期限は明日です")).toBeVisible();
  expect(screen.queryByText(staleNotice)).toBeNull();
  const sheet = within(screen.getByRole("dialog", { name: "質問" }));
  expect(sheet.getByRole("textbox")).toHaveValue("期限は？");
  expect(sheet.getByText("在庫")).toBeVisible();
});

it("担当会話が消えた後は、詳細が読めても消える前に求めた記録で旧表示を復活させない", async () => {
  const { services, conversation } = assignedConversation();
  await openPhone(services);
  const store = services.conversations.store("c1");
  const earlier = deferred<Awaited<ReturnType<typeof conversation.api.events>>>();
  conversation.api.events.mockReturnValueOnce(earlier.promise);
  await act(async () => store.receive());
  conversation.api.get.mockRejectedValueOnce(
    new ConversationApiError(404, "not_found", "会話がありません"),
  );
  await act(async () => store.receive(stateChange));
  await act(async () => store.receive(draftChange));
  await act(async () =>
    earlier.resolve({
      events: [assistantText(2, "古い回答")],
      lastSeq: 2,
      hasMore: false,
    }),
  );
  expect(screen.getByText("開いた対象が見つかりません。一覧から選び直してください")).toBeVisible();
  conversation.api.events.mockResolvedValueOnce({
    events: [assistantText(2, "届いた回答")],
    lastSeq: 2,
    hasMore: false,
  });
  await act(async () => store.receive());
  expect(screen.getByText("届いた回答")).toBeVisible();
  expect(screen.queryByText("古い回答")).toBeNull();
});

it("再同期の記録が先に届き詳細だけ失敗しても、次の状態更新で最新の回答を読める", async () => {
  const { services, conversation } = assignedConversation();
  await openPhone(services);
  const store = services.conversations.store("c1");
  const detail = deferred<never>();
  conversation.api.get
    .mockReturnValueOnce(detail.promise)
    .mockResolvedValue(snapshot({ kind: "impl", lastSeq: 2 }));
  conversation.api.events
    .mockResolvedValueOnce({
      events: [],
      lastSeq: 2,
      hasMore: false,
    })
    .mockResolvedValueOnce({
      events: [assistantText(2, "保存した回答")],
      lastSeq: 2,
      hasMore: false,
    });
  await act(async () => store.receive());
  await act(async () => detail.reject(new Error("詳細を読めません")));
  expect(screen.getByText(staleNotice)).toBeVisible();
  await act(async () => store.receive(stateChange));
  expect(screen.getByText("保存した回答")).toBeVisible();
  expect(screen.queryByText(staleNotice)).toBeNull();
});

it.each(["get", "events"] as const)(
  "担当会話が %s で見つからなくなれば、質問を閉じて一覧への案内を出す",
  async (source) => {
    const { services, conversation } = assignedConversation();
    await openPhone(services);
    await askAboutLine(null, "在庫");
    const store = services.conversations.store("c1");
    const missing = new ConversationApiError(404, "not_found", "会話がありません");
    conversation.api[source].mockRejectedValueOnce(missing);
    await act(async () => {
      if (source === "get") store.receive(stateChange);
      else await expect(store.load()).rejects.toThrow("会話がありません");
    });
    expect(
      screen.getByText("開いた対象が見つかりません。一覧から選び直してください"),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "一覧へ戻る" })).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("在庫")).toBeNull();
  },
);

it("見つからなくなった担当会話の再同期に失敗しても、消えた会話を再表示しない", async () => {
  const { services, conversation } = assignedConversation();
  await openPhone(services);
  const store = services.conversations.store("c1");
  conversation.api.get
    .mockRejectedValueOnce(new ConversationApiError(404, "not_found", "会話がありません"))
    .mockRejectedValueOnce(new Error("通信が切れました"));
  await act(async () => store.receive(stateChange));
  await act(async () => store.receive());

  expect(screen.getByText("開いた対象が見つかりません。一覧から選び直してください")).toBeVisible();
  expect(screen.queryByText("在庫")).toBeNull();
  await act(async () => store.receive());
  expect(screen.getByText("在庫")).toBeVisible();
});

it("担当会話が替われば前の質問と案内を閉じ、前の担当の遅れた取得失敗も現在の会話へ出さない", async () => {
  const { services, conversation } = assignedConversation();
  const changed = issueUpdate(services);
  await openPhone(services);
  await askAboutLine(null, "在庫");
  const store = services.conversations.store("c1");
  const pending = deferred<never>();
  conversation.api.get
    .mockRejectedValueOnce(new Error("通信が切れました"))
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue(snapshot({ id: "c2", kind: "impl" }));
  await act(async () => store.receive(draftChange));
  expect(screen.getByText(staleNotice)).toBeVisible();
  await act(async () => store.receive(stateChange));

  vi.mocked(services.issues.get).mockResolvedValue(
    issueView({
      id: "i1",
      state: "implementing",
      conversations: [{ id: "c2", kind: "impl", runState: "idle" }],
    }),
  );
  conversation.api.events.mockResolvedValue({
    events: [assistantText(1, "予約")],
    lastSeq: 1,
    hasMore: false,
  });
  await changed();
  await act(async () =>
    pending.reject(new ConversationApiError(404, "not_found", "会話がありません")),
  );

  expect(screen.getByText("予約")).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText(staleNotice)).toBeNull();
});

const designLine = {
  page: "設計レビュー",
  open: reviewing,
  path: /docs\/stock\.md/,
  line: "予約時に確保する",
};
const prLine = {
  page: "PR の確認",
  open: waitingMerge,
  path: /src\/calendar\/holiday\.ts/,
  line: "return days",
};
it.each([
  {
    ...designLine,
    button: "指摘を書いて差し戻す",
    kind: "design",
    state: "design",
    forward: false,
  },
  { ...prLine, button: "指摘を書いて戻す", kind: "impl", state: "implementing", forward: true },
] as const)(
  "$page から同じ URL の担当会話に替わると指摘の履歴があっても返事を補完でき、「戻る」で前の画面に戻る",
  async ({ open, button, kind, state, forward }) => {
    const { services, conversation } = open();
    const browser = memoryWindow("/");
    const navigation = createHistoryNavigation(browser);
    services.navigation = navigation;
    navigation.open("/issues/i1");
    const changed = issueUpdate(services);
    conversation.api.files.mockResolvedValue({ files: ["src/order.ts"], truncated: false });
    await openPhone(services);
    fireEvent.click(screen.getByRole("button", { name: button }));
    expect(screen.getByRole("dialog")).toBeVisible();
    if (forward) act(() => browser.history.back());
    vi.mocked(services.issues.get).mockResolvedValue(
      issueView({ id: "i1", state, conversations: [{ id: kind + "-1", kind, runState: "idle" }] }),
    );
    await changed();
    if (forward) act(() => browser.history.go(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    const reply = screen.getByRole("textbox", { name: "返事" });
    await act(async () => {
      reply.focus();
      fireEvent.change(reply, { target: { value: "@src" } });
    });
    fireEvent.click(screen.getByRole("button", { name: "src/order.ts" }));
    expect(reply).toHaveValue("@src/order.ts ");
    await act(async () => navigation.back());
    expect(navigation.current()).toBe("/");
  },
);

it("設計の指摘シートで保存失敗の通知を待ち、同じ URL の PR の確認に指摘シートを持ち越さない", async () => {
  const { services, conversation } = reviewing();
  const changed = issueUpdate(services);
  const merge = waitingMerge().services;
  services.pr = merge.pr;
  const saved = deferred<never>();
  conversation.stockApi.add.mockReturnValueOnce(saved.promise);
  await openPhone(services);
  await askAboutLine(designLine.path, designLine.line);
  fireEvent.change(screen.getByRole("textbox", { name: "質問" }), {
    target: { value: "期限は？" },
  });
  fireEvent.click(screen.getByRole("button", { name: "ストックする" }));
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  fireEvent.click(screen.getByRole("button", { name: "指摘を書いて差し戻す" }));
  await act(async () => saved.reject(new Error("期限の質問を保存できません")));
  act(() => conversation.clock.advance(3000));
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  expect(screen.getByRole("alert").textContent).toBe("期限の質問を保存できません");
  fireEvent.click(screen.getByRole("button", { name: "指摘を書いて差し戻す" }));
  services.issues.get = merge.issues.get;
  await changed();
  expect(screen.getByRole("button", { name: "指摘を書いて戻す" })).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

const assignedLine = { page: "担当会話", open: assignedConversation, path: null, line: "在庫" };

it.each([
  { ...designLine, source: "design" },
  { ...prLine, source: "pr" },
  { ...designLine, source: "issues" },
  { ...prLine, source: "issues" },
  { ...assignedLine, source: "issues" },
] as const)(
  "$page で $source の再読み込みに失敗しても引用と入力を残し、閉じた欄の失敗も読み直した後まで保つ",
  async ({ open, path, line, source }) => {
    const { services, conversation } = open();
    const changed = issueUpdate(services);
    const first = deferred<never>();
    const second = deferred<never>();
    conversation.stockApi.add
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    await openPhone(services);
    await askAboutLine(path, line);
    fireEvent.change(screen.getByRole("textbox", { name: "質問" }), {
      target: { value: "期限は？" },
    });
    fireEvent.click(screen.getByRole("button", { name: "ストックする" }));
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    await act(async () => first.reject(new Error("質問を保存できません")));
    act(() => conversation.clock.advance(1000));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "指示" })));
    fireEvent.change(screen.getByRole("textbox", { name: "指示" }), {
      target: { value: "直して" },
    });
    fireEvent.click(screen.getByRole("button", { name: "ストックする" }));

    vi.mocked(services[source].get).mockRejectedValueOnce(new Error("通信が切れました"));
    await changed();
    await act(async () => second.reject(new Error("指示を保存できません")));
    act(() => conversation.clock.advance(3000));

    const sheet = within(screen.getByRole("dialog", { name: "指示" }));
    expect(sheet.getByRole("textbox")).toHaveValue("直して");
    expect(sheet.getByText(line)).toBeVisible();
    expect(sheet.getByRole("alert").textContent).toBe("指示を保存できません");
    expect(screen.getByText("再読み込みに失敗しました。前の内容を表示しています")).toBeVisible();
    expect(screen.queryByText("質問を保存できません")).toBeNull();
    await act(async () => fireEvent.click(sheet.getByRole("button", { name: "ストックする" })));
    expect(screen.getByRole("alert").textContent).toBe("質問を保存できません");
    await changed();
    expect(screen.queryByText("再読み込みに失敗しました。前の内容を表示しています")).toBeNull();
    act(() => conversation.clock.advance(1999));
    expect(screen.getByRole("alert").textContent).toBe("質問を保存できません");
    act(() => conversation.clock.advance(1));
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

it.each([
  { ...designLine, source: "design", api: createDesignApi },
  { ...prLine, source: "pr", api: createPrApi },
] as const)(
  "$page の再読み込みで対象が見つからなければ、引用と入力シートを閉じて一覧への案内を出す",
  async ({ open, source, api, path, line }) => {
    const { services } = open();
    const changed = issueUpdate(services);
    await openPhone(services);
    await askAboutLine(path, line);
    services[source].get = api(async () =>
      Response.json(
        { error: { code: "not_found", message: "issue がありません" } },
        { status: 404 },
      ),
    ).get;
    await changed();

    expect(
      screen.getByText("開いた対象が見つかりません。一覧から選び直してください"),
    ).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(line)).toBeNull();
  },
);

it.each([
  { ...designLine, source: "design", state: "design_review", kind: "design" },
  { ...prLine, source: "pr", state: "implementing", kind: "impl" },
] as const)(
  "$page の読み直しに失敗しても issue で担当の交代が分かれば前の質問を閉じる",
  async ({ open, source, path, line, state, kind }) => {
    const { services } = open();
    const changed = issueUpdate(services);
    const assigned = (id: string) =>
      issueView({
        id: "i1",
        state,
        conversations: [{ id, kind, runState: "idle" }],
      });
    vi.mocked(services.issues.get)
      .mockResolvedValueOnce(assigned(kind + "-1"))
      .mockResolvedValue(assigned(kind + "-2"));
    await openPhone(services);
    await askAboutLine(path, line);
    vi.mocked(services[source].get).mockRejectedValue(new Error("通信が切れました"));
    await changed();

    expect(screen.getByText("通信が切れました")).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(line)).toBeNull();
  },
);

it("PR の保存済みの内容が別の担当のものなら、前の担当へストックできない", async () => {
  const { services } = waitingMerge();
  const changed = issueUpdate(services);
  await openPhone(services);
  await askAboutLine(prLine.path, prLine.line);
  vi.mocked(services.issues.get).mockResolvedValue(
    issueView({
      id: "i1",
      state: "implementing",
      conversations: [{ id: "impl-2", kind: "impl", runState: "idle" }],
    }),
  );
  vi.mocked(services.pr.get).mockResolvedValue({
    ...base,
    implConversationId: "impl-1",
    files: [file],
    fetchError: "CI を確認できません",
  });
  await changed();

  expect(screen.getByText("CI を確認できません")).toBeVisible();
  expect(screen.getByRole("button", { name: "再読み込み" })).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("PR の取得で保存済みの内容と失敗の理由が届いたら、質問の入力中も再読み込みの失敗を知らせる", async () => {
  const { services } = waitingMerge();
  const changed = issueUpdate(services);
  await openPhone(services);
  await askAboutLine(prLine.path, prLine.line);
  vi.mocked(services.pr.get).mockResolvedValue({
    ...base,
    implConversationId: "impl-1",
    files: [file],
    fetchError: "CI を確認できません",
  });
  await changed();

  expect(screen.getByText("再読み込みに失敗しました。前の内容を表示しています")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  expect(screen.getByText("CI を確認できません")).toBeVisible();
});

it.each([
  { ...designLine, id: "design-1" },
  { ...prLine, id: "impl-1" },
])(
  "（US-081）$page を開いた後に担当会話が決まると、その会話の候補を使い、同じ送り先の再取得では質問と引用を残す",
  async ({ page, id, open, path, line }) => {
    const { services, conversation } = open();
    const changed = issueUpdate(services);
    if (page === "設計レビュー") {
      vi.mocked(services.design.get).mockResolvedValueOnce({
        ...design,
        designConversationId: null,
        files: [],
      });
    } else {
      vi.mocked(services.pr.get).mockResolvedValueOnce({
        ...base,
        implConversationId: null,
        files: [],
      });
    }
    conversation.api.files.mockResolvedValue({ files: ["src/order.ts"], truncated: false });
    await openPhone(services);

    await changed();
    await askAboutLine(path, line);
    const input = screen.getByRole("textbox", { name: "質問" });
    await act(async () => {
      input.focus();
      fireEvent.change(input, { target: { value: "見て。@sr" } });
    });
    fireEvent.click(screen.getByRole("button", { name: "src/order.ts" }));
    if (page === "設計レビュー") {
      vi.mocked(services.design.get).mockResolvedValue({ ...design, headCommit: "b".repeat(40) });
    } else {
      vi.mocked(services.pr.get).mockResolvedValue({
        ...base,
        implConversationId: id,
        files: [file],
        fetchedAt: base.fetchedAt + 1,
      });
    }
    await changed();

    expect(conversation.api.files.mock.calls).toEqual([[id]]);
    const sheet = within(screen.getByRole("dialog", { name: "質問" }));
    expect(sheet.getByRole("textbox")).toHaveValue("見て。@src/order.ts ");
    expect(sheet.getByText(line)).toBeVisible();
  },
);

it.each([
  { ...designLine, source: "design", kind: "design", state: "design_review" },
  { ...prLine, source: "pr", kind: "impl", state: "implementing" },
] as const)(
  "$page の詳細で先に分かった担当に issue が追いついても、読み直し中と失敗時に引用、入力、保存失敗を保つ",
  async ({ open, source, kind, state, path, line }) => {
    const { services, conversation } = open();
    const changed = issueUpdate(services);
    const assigned = (id: string) =>
      issueView({
        id: "i1",
        state,
        conversations: [{ id, kind, runState: "idle" }],
      });
    const issue = vi.mocked(services.issues.get);
    issue
      .mockResolvedValueOnce(assigned(kind + "-1"))
      .mockRejectedValueOnce(new Error("issue を取得できません"))
      .mockResolvedValue(assigned(kind + "-2"));
    await openPhone(services);
    if (kind === "design") {
      vi.mocked(services.design.get).mockResolvedValue({
        ...design,
        designConversationId: "design-2",
      });
    } else {
      vi.mocked(services.pr.get).mockResolvedValue({
        ...base,
        files: [file],
        implConversationId: "impl-2",
      });
    }
    await changed();
    await askAboutLine(path, line);
    const saved = deferred<never>();
    conversation.stockApi.add.mockReturnValueOnce(saved.promise);
    fireEvent.change(screen.getByRole("textbox", { name: "質問" }), {
      target: { value: "期限は？" },
    });
    fireEvent.click(screen.getByRole("button", { name: "ストックする" }));
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    await act(async () => saved.reject(new Error("質問を保存できません")));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "指示" })));
    fireEvent.change(screen.getByRole("textbox", { name: "指示" }), {
      target: { value: "確認して" },
    });

    const detail = deferred<never>();
    vi.mocked(services[source].get).mockReturnValue(detail.promise);
    await changed();
    expect(screen.getByRole("textbox", { name: "指示" })).toHaveValue("確認して");
    await act(async () => detail.reject(new Error("読み直せません")));

    const sheet = within(screen.getByRole("dialog", { name: "指示" }));
    expect(sheet.getByText(line)).toBeVisible();
    expect(sheet.getByRole("textbox")).toHaveValue("確認して");
    expect(screen.getByText("再読み込みに失敗しました。前の内容を表示しています")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(screen.getByRole("alert").textContent).toBe("質問を保存できません");
  },
);

it.each([
  { ...designLine, source: "design", kind: "design", state: "design_review" },
  { ...prLine, source: "pr", kind: "impl", state: "implementing" },
] as const)(
  "$page の詳細の取得失敗は、issue が同じ担当に追いついても詳細を読み直せるまで知らせる",
  async ({ open, source, kind, state, path, line }) => {
    const { services } = open();
    const changed = issueUpdate(services);
    await openPhone(services);
    await askAboutLine(path, line);
    fireEvent.change(screen.getByRole("textbox", { name: "質問" }), {
      target: { value: "期限は？" },
    });
    vi.mocked(services.issues.get).mockRejectedValueOnce(new Error("issue を取得できません"));
    const detail = vi.mocked(services[source].get);
    detail.mockRejectedValueOnce(new Error("詳細を取得できません"));
    await changed();
    expect(screen.getByText(staleNotice)).toBeVisible();
    vi.mocked(services.issues.get).mockResolvedValue(
      issueView({ id: "i1", state, conversations: [{ id: kind + "-1", kind, runState: "idle" }] }),
    );
    const pending = deferred<never>();
    detail.mockReturnValue(pending.promise);
    await changed();
    expect(screen.getByText(staleNotice)).toBeVisible();
    expect(screen.getByRole("textbox", { name: "質問" })).toHaveValue("期限は？");
    await act(async () => pending.reject(new Error("詳細を再取得できません")));
    expect(screen.getByText(staleNotice)).toBeVisible();
    detail.mockReset();
    await changed();
    expect(screen.queryByText(staleNotice)).toBeNull();
    expect(within(screen.getByRole("dialog")).getByText(line)).toBeVisible();
  },
);

it("設計を開き直して再取得できたら、前の画面の遅れた失敗で案内を出さない", async () => {
  const { services } = reviewing();
  const browser = memoryWindow("/");
  services.navigation = createHistoryNavigation(browser);
  services.navigation.open("/issues/i1");
  const changed = issueUpdate(services);
  await openPhone(services);
  const pending = deferred<never>();
  vi.mocked(services.design.get)
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue({ ...design, policy: "新しい設計" });
  await changed();
  await act(async () => browser.history.back());
  await act(async () => browser.history.go(1));
  await changed();
  expect(screen.getByText("新しい設計")).toBeVisible();
  await act(async () => pending.reject(new Error("古い失敗")));
  expect(screen.getByText("新しい設計")).toBeVisible();
  expect(screen.queryByText(staleNotice)).toBeNull();
});

it("別のキャッシュで同じ設計が読めても、先に開いた画面の取得失敗は表示する", async () => {
  const { services } = reviewing();
  const pending = deferred<never>();
  vi.mocked(services.design.get).mockReturnValueOnce(pending.promise);
  await openPhone(services);
  await openPhone(reviewing().services);

  await act(async () => pending.reject(new Error("設計が読めません")));

  expect(screen.getByText("設計が読めません")).toBeVisible();
  expect(screen.getByText("在庫を先に確保する。")).toBeVisible();
});

it("PR が見つからなくなった後で同じ担当への古い成功が届いても、入力と前の差分を復元しない", async () => {
  const { services } = waitingMerge();
  const changed = issueUpdate(services);
  await openPhone(services);
  await askAboutLine(prLine.path, prLine.line);
  const earlier = deferred<PrResponse>();
  vi.mocked(services.pr.get)
    .mockReturnValueOnce(earlier.promise)
    .mockRejectedValueOnce(new ConversationApiError(404, "not_found", "PR がありません"));
  await changed();
  await changed();
  await act(async () => earlier.resolve({ ...base, implConversationId: "impl-1", files: [file] }));
  expect(screen.getByText("開いた対象が見つかりません。一覧から選び直してください")).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText(prLine.line)).toBeNull();
});

it.each([designLine, prLine])(
  "$page の担当が変わると前の担当への保存失敗は表示中も順番待ちも消える",
  async ({ page, open, path, line }) => {
    const { services, conversation } = open();
    const changed = issueUpdate(services);
    const first = deferred<never>();
    const second = deferred<never>();
    conversation.stockApi.add
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    await openPhone(services);
    await askAboutLine(path, line);
    const submitAndClose = (value: string) => {
      fireEvent.change(screen.getByRole("textbox", { name: "質問" }), { target: { value } });
      fireEvent.click(screen.getByRole("button", { name: "ストックする" }));
      fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    };
    submitAndClose("期限は？");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "質問" })));
    submitAndClose("対象は？");
    expect(conversation.stockApi.add).toHaveBeenCalledTimes(2);
    await act(async () => first.reject(new Error("期限の質問を保存できません")));
    await act(async () => second.reject(new Error("対象の質問を保存できません")));
    expect(screen.getByRole("alert").textContent).toBe("期限の質問を保存できません");

    if (page === "設計レビュー") {
      vi.mocked(services.design.get).mockResolvedValue({
        ...design,
        designConversationId: "design-2",
      });
    } else {
      vi.mocked(services.pr.get).mockResolvedValue({
        ...base,
        implConversationId: "impl-2",
        files: [file],
      });
    }
    await changed();
    expect(screen.getByRole("button", { name: path })).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    act(() => conversation.clock.advance(3000));
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

it("設計の担当会話が変わると前の質問を閉じ、ブラウザの戻るで設計を開く前の画面に戻る", async () => {
  const { services } = reviewing();
  const navigation = createMemoryNavigation("/");
  navigation.open("/issues/i1/design");
  services.navigation = navigation;
  const changed = issueUpdate(services);
  await openPhone(services);
  await askAboutLine(/docs\/stock\.md/, "予約時に確保する");
  expect(screen.getByRole("dialog", { name: "質問" })).toBeVisible();

  vi.mocked(services.design.get).mockResolvedValue({ ...design, designConversationId: "design-2" });
  await changed();

  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => navigation.browserBack());
  expect(navigation.current()).toBe("/");
});

it("（US-081）PR の差分で削除の行から前後の文脈の行までを選んで指示をストックすると、削除の行は元の側、文脈の行は新しい側の行番号で引用する", async () => {
  const { services, conversation } = waitingMerge();
  const pr: PrResponse = {
    ...base,
    issueId: "i1",
    implConversationId: "impl-1",
    files: [
      {
        ...file,
        path: "src/stock.ts",
        additions: 1,
        deletions: 1,
        hunks: [
          {
            oldStart: 10,
            oldLines: 3,
            newStart: 10,
            newLines: 3,
            lines: [" 在庫を読む", "+在庫を確保する", "-在庫を減らす", " 結果を返す"],
          },
        ],
      },
    ],
  };
  vi.mocked(services.pr.get).mockResolvedValue(pr);
  await openPhone(services);
  fireEvent.click(await screen.findByRole("button", { name: "src/stock.ts +1 −1" }));

  selectAcross("在庫を減らす", "結果を返す");
  fireEvent.click(await screen.findByRole("button", { name: "指示" }));
  fireEvent.change(screen.getByRole("textbox", { name: "指示" }), {
    target: { value: "減らす処理を残してください" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "ストックする" }));
  });

  expect(conversation.stockApi.add.mock.calls).toEqual([
    [
      "impl-1",
      {
        kind: "instruction",
        text: "減らす処理を残してください",
        quote: {
          kind: "pr_diff",
          mode: "line",
          path: "src/stock.ts",
          commit: base.pr!.headSha,
          text: "在庫を減らす\n結果を返す",
          start: { side: "old", line: 11, col: 0 },
          end: { side: "new", line: 12, col: 5 },
        },
      },
    ],
  ]);
});

it("PR の確認で「merge を許可する」を押すと、表示した PR の先頭のコミットで許可を送り、一覧へ戻る", async () => {
  const { services } = waitingMerge();
  await openPhone(services);

  await act(async () => {
    fireEvent.click(await screen.findByRole("button", { name: "merge を許可する" }));
  });

  expect(vi.mocked(services.pr.allowMerge).mock.calls).toEqual([["i1", base.pr!.headSha]]);
  expect(services.navigation.current()).toBe("/");
});

it("PR の確認で指摘を書いて送ると (応答の前にもう一度押しても 1 回だけ)、ストックの指示だけを添えて実装の会話へ届け、一覧に着く", async () => {
  const { services, conversation } = waitingMerge();
  conversation.stockItems.push({
    id: "stock-8",
    conversationId: "impl-1",
    images: [],
    kind: "question",
    text: "年はどこから取りますか?",
    quote: { kind: "terminal", mode: "line", text: "fetchHolidays()" },
    state: "stocked",
    stale: false,
    sentAt: null,
    sentSeq: null,
    thread: null,
    githubCommentUrl: null,
  });
  conversation.stockItems.push({
    id: "stock-9",
    conversationId: "impl-1",
    images: [],
    kind: "instruction",
    text: "祝日の年を渡して",
    quote: { kind: "terminal", mode: "line", text: "fetchHolidays()" },
    state: "stocked",
    stale: false,
    sentAt: null,
    sentSeq: null,
    thread: null,
    githubCommentUrl: null,
  });
  await openPhone(services);

  fireEvent.click(await screen.findByRole("button", { name: "指摘を書いて戻す" }));
  fireEvent.change(screen.getByRole("textbox", { name: "戻す指摘" }), {
    target: { value: "祝日の取得を年ごとにしてください" },
  });
  const send = screen.getByRole("button", { name: "送る" });
  fireEvent.click(send);
  fireEvent.click(send);
  await waitFor(() => expect(services.navigation.current()).toBe("/"));

  expect(conversation.api.send.mock.calls.map(([id, body]) => [id, body])).toEqual([
    [
      "impl-1",
      {
        text: "祝日の取得を年ごとにしてください",
        images: [],
        mode: "send",
        clientMessageId: "id-1",
        stockIds: ["stock-9"],
      },
    ],
  ]);
});

it.each([
  {
    reason: "利用枠切れ",
    stopReason: "usage_limit",
    stopDetail: "利用枠を使い切りました",
    runState: "usage_limited",
    button: "いま再開する",
  },
  {
    reason: "失敗",
    stopReason: "failed",
    stopDetail: "AI の処理が失敗しました",
    runState: "failed",
    button: "再開する",
  },
] as const)(
  "$reason で止まった issue で「$button」を押すと、担当の会話に再開を送る",
  async ({ stopReason, stopDetail, runState, button }) => {
    const { services, conversation } = appServices("/issues/i1", {
      issues: {
        get: vi.fn(async () =>
          issueView({
            id: "i1",
            state: "stopped",
            stopReason,
            stopDetail,
            stoppedFrom: "implementing",
            conversations: [{ id: "impl-1", kind: "impl", runState }],
          }),
        ),
        project: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        confirm: vi.fn(),
      },
    });
    await openPhone(services);

    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: button }));
    });

    expect(conversation.api.resume.mock.calls).toEqual([["impl-1"]]);
  },
);

it("止まった issue で担当の会話を読めないと、「止まる前にしていたこと」に読めなかった理由を出す", async () => {
  const { services, conversation } = appServices("/issues/i1", {
    issues: {
      get: vi.fn(async () =>
        issueView({
          id: "i1",
          state: "stopped",
          stopReason: "failed",
          stopDetail: "AI の処理が失敗しました",
          stoppedFrom: "implementing",
          conversations: [{ id: "impl-1", kind: "impl", runState: "failed" }],
        }),
      ),
      project: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      confirm: vi.fn(),
    },
  });
  conversation.api.events.mockRejectedValue(new Error("会話を読めませんでした"));
  await openPhone(services);

  const heading = await screen.findByRole("heading", { name: "止まる前にしていたこと" });
  await waitFor(() =>
    expect(heading.nextElementSibling?.textContent).toBe("会話を読めませんでした"),
  );
});

it("設計レビューを開いているあいだに issue の変化が届くと、設計を読み直して新しい修正方針を出す", async () => {
  const { services } = reviewing();
  let changed = () => {};
  services.watchIssue = vi.fn((_id: string, receive: () => void) => {
    changed = receive;
    return () => {};
  });
  await openPhone(services);
  await screen.findByText("在庫を先に確保する。");
  vi.mocked(services.design.get).mockResolvedValue({ ...design, policy: "期限を設定から読む。" });

  await act(async () => {
    changed();
  });

  expect(await screen.findByText("期限を設定から読む。")).toBeTruthy();
});

const issueApis = (issue: Parameters<typeof issueView>[0]) => ({
  get: vi.fn(async () => issueView({ id: "i1", ...issue })),
  project: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  confirm: vi.fn(),
});

it.each([
  {
    label: "設計レビューの修正方針",
    url: "/issues/i1",
    patch: () => ({
      issues: issueApis({ state: "design_review" }),
      design: {
        get: vi.fn(async () => ({
          ...design,
          policy: "予約の画面\n![予約の画面](https://example.com/shot.png)",
        })),
        approve: vi.fn(),
        reject: vi.fn(),
      },
    }),
    open: async () => {},
    src: "https://example.com/shot.png",
    referrer: "no-referrer",
  },
  {
    label: "PR の確認の動作確認",
    url: "/issues/i1/diff",
    patch: () => ({
      issues: issueApis({ state: "stopped", stopReason: "merge_confirm" }),
      pr: {
        get: vi.fn(async () => ({
          ...base,
          issueId: "i1",
          files: [file],
          evidence: {
            markdown: "予約の画面\n![予約の画面](https://example.com/shot.png)",
            images: [],
          },
        })),
        allowMerge: vi.fn(),
      },
    }),
    open: async () => {
      fireEvent.click(await screen.findByRole("button", { name: "PR の本文を開く" }));
    },
    src: "https://example.com/shot.png",
    referrer: "no-referrer",
  },
  {
    label: "issue の概要の本文",
    url: "/issues/i1",
    patch: () => ({
      issues: issueApis({
        state: "ready",
        body: "予約の画面\n![予約の画面](/Users/me/shot.png)",
      }),
    }),
    open: async () => {},
    src: "/api/local-images?path=%2FUsers%2Fme%2Fshot.png",
    referrer: null,
  },
])(
  "（US-081）$label の Markdown の画像は、その行のすぐ下に並び、押すと画像のビューアに出る",
  async ({ url, patch, open, src, referrer }) => {
    const { services } = appServices(url, patch());
    await openPhone(services);
    await open();
    const line = (await screen.findByText("[画像: 予約の画面]")).parentElement!;
    const strip = line.nextElementSibling!;
    const shown = strip.querySelector("img")!;

    fireEvent.click(within(strip as HTMLElement).getByRole("button", { name: "予約の画面" }));

    const viewer = screen.getByRole("dialog", { name: "画像のビューア" });
    const large = viewer.querySelector("img")!;
    expect({
      strip: strip.getAttribute("aria-label"),
      shown: [shown.getAttribute("src"), shown.getAttribute("referrerpolicy")],
      title: within(viewer).getByRole("heading").textContent,
      large: [large.getAttribute("src"), large.getAttribute("referrerpolicy")],
    }).toEqual({
      strip: "画像の並び",
      shown: [src, referrer],
      title: "画像 1 / 1",
      large: [src, referrer],
    });
  },
);

it("issue の概要の本文の相対パスの画像は、読み込まずに「[画像: <代わりの文>]」の文字だけを出す", async () => {
  const { services } = appServices("/issues/i1", {
    issues: issueApis({ state: "ready", body: "![図](docs/a.png)\n以上" }),
  });
  await openPhone(services);

  const line = (await screen.findByText("[画像: 図]")).parentElement!;
  expect(line.nextElementSibling?.textContent).toBe("以上");
});

it("issue の概要の画像を画像のビューアで見ているあいだに issue が消えると、ビューアを閉じて「開いた対象が見つかりません」を出す", async () => {
  let changed = () => {};
  const get = vi.fn(async () =>
    issueView({ id: "i1", state: "ready", body: "![予約の画面](/Users/me/shot.png)" }),
  );
  const { services } = appServices("/issues/i1", {
    issues: { ...issueApis({}), get },
    watchIssue: vi.fn((_id: string, listener: () => void) => {
      changed = listener;
      return () => {};
    }),
  });
  await openPhone(services);
  fireEvent.click(await screen.findByRole("button", { name: "予約の画面" }));
  const opened = screen.queryAllByRole("dialog", { name: "画像のビューア" }).length;
  get.mockRejectedValue(
    new IssueApiError(
      "not_found",
      "issue またはプロジェクトが見つかりません。読み直してください。",
    ),
  );

  await act(async () => changed());
  const message = (await screen.findByText(/^開いた対象が見つかりません/)).textContent;

  expect({
    opened,
    viewer: screen.queryAllByRole("dialog", { name: "画像のビューア" }).length,
    message,
    url: services.navigation.current(),
  }).toEqual({
    opened: 1,
    viewer: 0,
    message: "開いた対象が見つかりません。一覧から選び直してください",
    url: "/issues/i1",
  });
});

it("（US-081）設計レビューの方針で段落をまたいで表を開き、確認点は別にタップで開く", async () => {
  const { services } = reviewing();
  vi.mocked(services.design.get).mockResolvedValue({
    ...design,
    policy: "<details>\n<summary>方針</summary>\n先頭\n\n|項目|値|\n|---|---|\n|数|1|\n</details>",
    checks: ["<details>\n確認\n</details>"],
  });
  await openPhone(services);
  const policy = await screen.findByRole("button", { name: "方針" });
  fireEvent.click(policy);
  expect(screen.getByRole("table").parentElement).toHaveClass("overflow-x-auto");
  fireEvent.click(screen.getByRole("button", { name: "詳細" }));
  fireEvent.click(policy);
  expect(screen.queryByText("先頭")).toBeNull();
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.getByText("確認")).toBeVisible();
});

it("（US-081）PR の本文内の見出しをタップしても外側は開いたまま表だけを開閉する", async () => {
  const { services } = waitingMerge();
  vi.mocked(services.pr.get).mockResolvedValue({
    ...base,
    issueId: "i1",
    evidence: { markdown: "<details open>\n|列|値|\n|---|---|\n|番号|2|\n</details>", images: [] },
  });
  await openPhone(services);
  const body = await screen.findByRole("button", { name: "PR の本文を開く" });
  fireEvent.click(body);
  expect(screen.getByRole("table").parentElement).toHaveClass("overflow-x-auto");
  fireEvent.click(screen.getByRole("button", { name: "詳細" }));
  expect(screen.queryByRole("table")).toBeNull();
  expect(body).toHaveAttribute("aria-expanded", "true");
});

it("（US-081）issue の概要で見出しをタップすると表が開閉し、表の後の文が残る", async () => {
  const { services } = appServices("/issues/i1", {
    issues: issueApis({
      state: "ready",
      body: "<details><summary>結果</summary>\n|列|値|\n|---|---|\n|番号|2|\n</details>\n次",
    }),
  });
  await openPhone(services);
  const header = await screen.findByRole("button", { name: "結果" });
  fireEvent.click(header);
  expect(screen.getByRole("table").parentElement).toHaveClass("overflow-x-auto");
  fireEvent.click(header);
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.getByText("次")).toBeVisible();
});

it("PR の本文を開き直しても、節の開閉は維持し、閉じた間は画像を出さない", async () => {
  const { services } = waitingMerge();
  vi.mocked(services.pr.get).mockResolvedValue({
    ...base,
    issueId: "i1",
    evidence: {
      markdown:
        "<details>\n![画像](https://example.test/a.png)\n</details>\n<details open><summary>補足</summary>\n文\n</details>",
      images: [],
    },
  });
  await openPhone(services);
  const outer = await screen.findByRole("button", { name: "PR の本文を開く" });
  fireEvent.click(outer);
  fireEvent.click(screen.getByRole("button", { name: "詳細" }));
  fireEvent.click(screen.getByRole("button", { name: "補足" }));
  fireEvent.click(outer);
  expect(screen.queryByRole("button", { name: "画像" })).toBeNull();
  fireEvent.click(outer);
  expect(screen.getByRole("button", { name: "画像" })).toBeVisible();
  expect(screen.getByRole("button", { name: "補足" })).toHaveAttribute("aria-expanded", "false");
});

it("修正方針で複数の段落を開いても、画像と図のビューアは選んだ段落に限る", async () => {
  const { services } = reviewing();
  const first = "![前](https://example.test/a.png)\n~~~mermaid\nA\n~~~";
  const second = "![次](https://example.test/b.png)\n~~~mermaid\nB\n~~~";
  vi.mocked(services.design.get).mockResolvedValue({
    ...design,
    policy: "<details>\n" + first + "\n\n" + second + "\n</details>",
  });
  await openPhone(services, async () => '<svg viewBox="0 0 100 100"></svg>');
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "詳細" })));
  const diagrams = screen
    .getAllByRole("button", { name: /図 / })
    .map((el) => el.getAttribute("aria-label"));
  fireEvent.click(screen.getByRole("button", { name: "前" }));
  const viewer = screen.getByRole("dialog", { name: "画像のビューア" });
  expect([within(viewer).getByRole("heading").textContent, diagrams]).toEqual([
    "画像 1 / 1",
    ["図 1 / 1", "図 1 / 1"],
  ]);
});

it("同じ設計の再取得で節を保ち、別の版では方針と確認点を閉じ直す", async () => {
  const { services } = reviewing();
  let refresh = () => {};
  services.watchIssue = vi.fn((_id: string, receive: () => void) => {
    refresh = receive;
    return () => {};
  });
  const submitted = {
    ...design,
    policy: "<details>\n案\n</details>",
    checks: ["<details>\n点\n</details>"],
  };
  vi.mocked(services.design.get).mockResolvedValue(submitted);
  await openPhone(services);
  const headers = () => screen.getAllByRole("button", { name: "詳細" });
  for (const header of headers()) fireEvent.click(header);
  await act(async () => refresh());
  expect(headers().map((el) => el.getAttribute("aria-expanded"))).toEqual(["true", "true"]);
  vi.mocked(services.design.get).mockResolvedValue({ ...submitted, submittedAt: 456 });
  await act(async () => refresh());
  expect(headers().map((el) => el.getAttribute("aria-expanded"))).toEqual(["false", "false"]);
});

it("概要の見出しのダブルクリックは1度だけ開き、次のタップでは閉じる", async () => {
  const { services } = appServices("/issues/i1", {
    issues: issueApis({ state: "ready", body: "<details>\n本文\n</details>" }),
  });
  await openPhone(services);
  const header = screen.getByRole("button", { name: "詳細" });
  fireEvent.click(header, { detail: 1 });
  fireEvent.click(header, { detail: 2 });
  fireEvent.doubleClick(header);
  expect(header).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(header, { detail: 1 });
  expect(header).toHaveAttribute("aria-expanded", "false");
});

it("同じ描画までに異なる見出しを続けて押すと両方の本文が出る", async () => {
  const { services } = appServices("/issues/i1", {
    issues: issueApis({
      state: "ready",
      body: "<details>\n甲\n</details>\n<details>\n乙\n</details>",
    }),
  });
  await openPhone(services);
  act(() => {
    for (const header of screen.getAllByRole("button", { name: "詳細" })) fireEvent.click(header);
  });
  expect(screen.getByText("甲")).toBeVisible();
  expect(screen.getByText("乙")).toBeVisible();
});

const guide = "[操作ガイド](https://example.com/guide)";
it.each([
  {
    label: "設計レビューの修正方針と確認点",
    prepare: () => {
      const { services } = reviewing();
      vi.mocked(services.design.get).mockResolvedValue({
        ...design,
        policy: guide,
        checks: ["[確認](https://example.com/check)"],
      });
      return services;
    },
    links: ["操作ガイド", "確認"],
    urls: ["https://example.com/guide", "https://example.com/check"],
  },
  {
    label: "PR の動作確認",
    prepare: () => {
      const { services } = waitingMerge();
      vi.mocked(services.pr.get).mockResolvedValue({
        ...base,
        issueId: "i1",
        evidence: { markdown: guide, images: [] },
      });
      return services;
    },
    open: true,
    links: ["操作ガイド"],
    urls: ["https://example.com/guide"],
  },
  {
    label: "issue の概要",
    prepare: () => {
      return appServices("/issues/i1", { issues: issueApis({ state: "ready", body: guide }) })
        .services;
    },
    links: ["操作ガイド"],
    urls: ["https://example.com/guide"],
  },
])(
  "（US-081）スマホの $label でリンクをタップするとそのページを開く",
  async ({ prepare, open, links, urls }) => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    try {
      await openPhone(prepare());
      if (open) fireEvent.click(await screen.findByRole("button", { name: "PR の本文を開く" }));
      for (const name of links) tapLink(await screen.findByRole("link", { name }));
      expect(opened.mock.calls).toEqual(urls.map((url) => [url, "_blank", "noopener,noreferrer"]));
    } finally {
      opened.mockRestore();
    }
  },
);

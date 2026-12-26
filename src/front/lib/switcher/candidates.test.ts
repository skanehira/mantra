import { expect, it } from "vite-plus/test";
import type { SwitcherResponse } from "../../../shared/inbox/schema";
import {
  buildCandidates,
  mergeOrder,
  orderCandidates,
  planOpen,
  planSplitOpen,
  visibleCandidates,
  type Candidate,
} from "./candidates";

const counts = { decision: 0, instruction: 0, working: 0 };
const conversation = (id: string, lastActivityAt: number, projectId = "p") => ({
  id,
  projectId,
  title: id,
  sign: "instruction" as const,
  unread: false,
  status: "",
  lastActivityAt,
  worktreeName: null,
  agent: "claude" as const,
});
const response: SwitcherResponse = {
  workspaces: [
    { id: "w", name: "仕事", projectIds: ["p"], counts },
    { id: "w2", name: "個人開発", projectIds: ["q"], counts },
  ],
  projects: [
    {
      id: "p",
      name: "shop-api",
      workspaceId: "w",
      colorIndex: 0,
      counts,
      conversationCount: 3,
    },
    {
      id: "q",
      name: "notes-cli",
      workspaceId: "w2",
      colorIndex: 1,
      counts,
      conversationCount: 0,
    },
  ],
  conversations: [conversation("c-old", 10), conversation("c-b", 30), conversation("c-a", 30)],
};
const keys = (candidates: readonly Candidate[]) => candidates.map(({ key }) => key);

it("（US-090）切り替えの窓を開くと「会話」の候補が並び、検索語が空のときは未読の会話が先頭に並ぶ。未読の会話と既読の会話はそれぞれ、このブラウザで最近開いた順に、開いた記録の無い会話が最後の更新の新しい順に続く。いま開いている会話は未読でも末尾に並ぶ", () => {
  const unread = (id: string, lastActivityAt: number) => ({
    ...conversation(id, lastActivityAt),
    unread: true,
  });
  const candidates = buildCandidates({
    ...response,
    conversations: [
      conversation("c-old", 10),
      conversation("c-new", 30),
      conversation("c-mid", 20),
      unread("c-cur", 40),
      unread("c-u-old", 5),
      unread("c-u-new", 25),
      unread("c-u-opened", 15),
      unread("c-u-opened-older", 15),
    ],
  });
  const recent = [
    { kind: "conversation" as const, id: "c-old", at: 9 },
    { kind: "conversation" as const, id: "c-u-opened", at: 12 },
    { kind: "conversation" as const, id: "c-u-opened-older", at: 11 },
  ];
  expect(
    keys(
      visibleCandidates(
        orderCandidates(candidates, recent, new Set(["conversation:c-cur"])),
        "",
        "conversation",
      ).map(({ candidate }) => candidate),
    ),
  ).toEqual([
    "conversation:c-u-opened",
    "conversation:c-u-opened-older",
    "conversation:c-u-new",
    "conversation:c-u-old",
    "conversation:c-old",
    "conversation:c-new",
    "conversation:c-mid",
    "conversation:c-cur",
  ]);
});

it("開いているあいだの読み直しでは基準の順を保ち、増えた候補を表示中の候補の手前に足し、消えた候補を外す", () => {
  const before = ["conversation:c-old", "conversation:c-b", "workspace:w"];
  const next = buildCandidates({
    ...response,
    conversations: [conversation("c-b", 99), conversation("c-new", 50)],
  });
  expect(
    keys(
      mergeOrder(before, next, [], new Set(["conversation:c-b", "workspace:w"])).filter(
        (c) => c.kind === "conversation" || c.key === "workspace:w",
      ),
    ),
  ).toEqual(["conversation:c-new", "conversation:c-b", "workspace:w"]);
});

it("検索語は行に出す題名の列の文字と比べ、種類を選べばその種類だけを残し、順位を決めた一致の文字の位置を返す", () => {
  const candidates = buildCandidates(response);
  expect(
    visibleCandidates(candidates, "c-b", "conversation").map(({ candidate, marks }) => [
      candidate.key,
      candidate.title,
      marks,
    ]),
  ).toEqual([["conversation:c-b", "c-b", [0, 1, 2]]]);
  expect(
    keys(visibleCandidates(candidates, "", "workspace").map(({ candidate }) => candidate)),
  ).toEqual(["workspace:w", "workspace:w2", "workspace:all"]);
});

it("題名の無い会話は「(題名なし)」を題名にし、「すべてのワークスペース」の件数は全プロジェクトの合計にする", () => {
  const candidates = buildCandidates({
    ...response,
    workspaces: response.workspaces.map((space, index) => ({
      ...space,
      counts: { decision: index + 1, instruction: 2, working: 0 },
    })),
    conversations: [{ ...conversation("blank", 1), title: "" }],
  });
  expect([
    candidates.find(({ key }) => key === "conversation:blank")?.title,
    candidates.find(({ key }) => key === "workspace:all"),
  ]).toEqual([
    "(題名なし)",
    {
      key: "workspace:all",
      kind: "workspace",
      id: "all",
      title: "すべてのワークスペース",
      workspaceId: "all",
      counts: { decision: 3, instruction: 4, working: 0 },
      projectNames: ["shop-api", "notes-cli"],
    },
  ]);
});

it.each([
  ["表示先と同じワークスペース", "workspace:w", "w", false, { kind: "stay" }],
  [
    "表示先と同じ所属のプロジェクト",
    "project:q",
    "w2",
    false,
    { kind: "navigate", url: "/projects/q" },
  ],
  ["主のウィンドウに表示中の会話", "conversation:c-a", "w", true, { kind: "stay" }],
])("%sを選ぶと開き方が決まる", (_name, key, shown, current, expected) => {
  const candidate = buildCandidates(response).find((c) => c.key === key)!;
  expect(planOpen(candidate, shown, current)).toEqual(expected);
});

it("表示中の候補が別の分割ウィンドウにあるときはその分割ウィンドウへフォーカスを移す計画を返し、操作中の分割ウィンドウにあるときは閉じるだけにする", () => {
  const candidate = buildCandidates(response).find((c) => c.key === "conversation:c-a")!;
  expect({
    other: planOpen(candidate, "w", true, "w2", "w1"),
    same: planOpen(candidate, "w", true, "w1", "w1"),
  }).toEqual({
    other: { kind: "focus", splitId: "w2" },
    same: { kind: "stay" },
  });
});

it.each([
  [
    "表示先と同じワークスペースの会話",
    "conversation:c-old",
    "horizontal" as const,
    "w",
    false,
    { kind: "split", direction: "horizontal", url: "/conversations/c-old" },
  ],
  [
    "別のワークスペースの会話",
    "conversation:c-old",
    "vertical" as const,
    "w2",
    false,
    {
      kind: "switch-split",
      direction: "vertical",
      workspaceId: "w",
      url: "/conversations/c-old",
    },
  ],
  [
    "すべてのワークスペースを表示中の会話",
    "conversation:c-old",
    "vertical" as const,
    "all",
    false,
    { kind: "split", direction: "vertical", url: "/conversations/c-old" },
  ],
  [
    "操作中の分割ウィンドウにある会話",
    "conversation:c-old",
    "horizontal" as const,
    "w",
    true,
    { kind: "stay" },
  ],
])(
  "%sを Ctrl+v / Ctrl+x で開く開き方が決まる",
  (_name, key, direction, shown, current, expected) => {
    const candidate = buildCandidates(response).find((c) => c.key === key)!;
    expect(planSplitOpen(candidate, direction, shown, current, "w1", "w1")).toEqual(expected);
  },
);

it("別の分割ウィンドウにある会話を Ctrl+v / Ctrl+x で開くとその分割へフォーカスを移し、会話以外の候補では何もしない", () => {
  const candidates = buildCandidates(response);
  const conversation = candidates.find((c) => c.key === "conversation:c-a")!;
  const project = candidates.find((c) => c.key === "project:p")!;
  expect({
    other: planSplitOpen(conversation, "horizontal", "w", true, "w2", "w1"),
    project: planSplitOpen(project, "horizontal", "w", false),
    workspace: planSplitOpen(
      candidates.find((c) => c.key === "workspace:w")!,
      "vertical",
      "w",
      false,
    ),
  }).toEqual({
    other: { kind: "focus", splitId: "w2" },
    project: null,
    workspace: null,
  });
});

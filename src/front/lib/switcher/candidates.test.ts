import { expect, it } from "vite-plus/test";
import type { SwitcherResponse } from "../../../shared/inbox/schema";
import {
  buildCandidates,
  mergeOrder,
  orderCandidates,
  planOpen,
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
  provider: "claude" as const,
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
      flowPaused: false,
      counts,
      conversationCount: 3,
      issueCount: 1,
    },
    {
      id: "q",
      name: "notes-cli",
      workspaceId: "w2",
      flowPaused: false,
      counts,
      conversationCount: 0,
      issueCount: 0,
    },
  ],
  conversations: [conversation("c-old", 10), conversation("c-b", 30), conversation("c-a", 30)],
  issues: [
    {
      id: "i",
      projectId: "p",
      number: 42,
      title: "在庫の引き当て",
      state: "triage",
      sign: "waiting",
      unread: false,
      status: "",
      priority: null,
      lastActivityAt: 20,
    },
  ],
};
const keys = (candidates: readonly Candidate[]) => candidates.map(({ key }) => key);

it("（US-090）検索語が空のときは、このブラウザで最近開いた順に候補が並び、開いた記録の無い会話と issue が最後の更新の新しい順に続く。いま開いている会話は末尾に並ぶ", () => {
  const candidates = buildCandidates(response);
  const recent = [
    { kind: "project" as const, id: "q", at: 5 },
    { kind: "conversation" as const, id: "c-old", at: 9 },
    { kind: "conversation" as const, id: "c-b", at: 7 },
  ];
  expect(
    keys(orderCandidates(candidates, recent, new Set(["conversation:c-b", "workspace:w"]))),
  ).toEqual([
    "conversation:c-old",
    "project:q",
    "conversation:c-a",
    "issue:i",
    "project:p",
    "workspace:w2",
    "workspace:all",
    "conversation:c-b",
    "workspace:w",
  ]);
});

it("開いているあいだの読み直しでは基準の順を保ち、増えた候補を表示中の候補の手前に足し、消えた候補を外す", () => {
  const before = ["conversation:c-old", "issue:i", "conversation:c-b", "workspace:w"];
  const next = buildCandidates({
    ...response,
    conversations: [conversation("c-b", 99), conversation("c-new", 50)],
  });
  expect(
    keys(
      mergeOrder(before, next, [], new Set(["conversation:c-b", "workspace:w"])).filter(
        (c) => ["conversation", "issue"].includes(c.kind) || c.key === "workspace:w",
      ),
    ),
  ).toEqual(["issue:i", "conversation:c-new", "conversation:c-b", "workspace:w"]);
});

it("検索語は行に出す題名の列の文字と比べ、種類を選べばその種類だけを残し、順位を決めた一致の文字の位置を返す", () => {
  const candidates = buildCandidates(response);
  expect(
    visibleCandidates(candidates, "#42", "issue").map(({ candidate, marks }) => [
      candidate.key,
      candidate.title,
      marks,
    ]),
  ).toEqual([["issue:i", "#42 在庫の引き当て", [0, 1, 2]]]);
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
  ["表示先と同じ所属の issue", "issue:i", "w", false, { kind: "navigate", url: "/issues/i" }],
  ["主のウィンドウに表示中の会話", "conversation:c-a", "w", true, { kind: "stay" }],
])("%sを選ぶと開き方が決まる", (_name, key, shown, current, expected) => {
  const candidate = buildCandidates(response).find((c) => c.key === key)!;
  expect(planOpen(candidate, shown, current)).toEqual(expected);
});

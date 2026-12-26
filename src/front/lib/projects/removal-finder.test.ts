import { expect, it } from "vite-plus/test";
import type { SwitcherResponse } from "../../../shared/inbox/schema";
import {
  acceptRemovalCandidates,
  buildRemovalCandidates,
  filterRemovalSelection,
  initialRemovalSelection,
  moveRemovalSelection,
  pickRemovalSelection,
  selectedRemovalIds,
  toggleRemovalSelection,
  visibleRemovalCandidates,
} from "./removal-finder";

const none = { decision: 0, instruction: 0, working: 0 };
const response: SwitcherResponse = {
  workspaces: [
    { id: "w1", name: "仕事", projectIds: ["p2", "p1"], counts: none },
    { id: "w2", name: "個人開発", projectIds: ["p3"], counts: none },
  ],
  projects: [
    {
      id: "p1",
      name: "shop-api",
      workspaceId: "w1",
      colorIndex: 0,
      counts: none,
      conversationCount: 3,
    },
    {
      id: "p2",
      name: "notes-cli",
      workspaceId: "w1",
      colorIndex: 1,
      counts: none,
      conversationCount: 1,
    },
    {
      id: "p3",
      name: "shop-web",
      workspaceId: "w2",
      colorIndex: 2,
      counts: none,
      conversationCount: 0,
    },
  ],
  conversations: [],
};

it("候補は保存した並び順のまま、所属のワークスペース名と会話の件数を持つ", () => {
  expect(buildRemovalCandidates(response)).toEqual([
    {
      key: "project:p1",
      id: "p1",
      title: "shop-api",
      workspaceId: "w1",
      workspaceName: "仕事",
      colorIndex: 0,
      conversationCount: 3,
    },
    {
      key: "project:p2",
      id: "p2",
      title: "notes-cli",
      workspaceId: "w1",
      workspaceName: "仕事",
      colorIndex: 1,
      conversationCount: 1,
    },
    {
      key: "project:p3",
      id: "p3",
      title: "shop-web",
      workspaceId: "w2",
      workspaceName: "個人開発",
      colorIndex: 2,
      conversationCount: 0,
    },
  ]);
});

it("検索語はプロジェクトの名前だけで絞り込み、所属のワークスペース名とは比べない", () => {
  const candidates = buildRemovalCandidates(response);
  const visible = (query: string) =>
    visibleRemovalCandidates(candidates, query).map(({ candidate, marks }) => [
      candidate.id,
      marks,
    ]);
  expect(visible("")).toEqual([
    ["p1", []],
    ["p2", []],
    ["p3", []],
  ]);
  expect(visible("shop")).toEqual([
    ["p1", [0, 1, 2, 3]],
    ["p3", [0, 1, 2, 3]],
  ]);
  expect(visible("個人開発")).toEqual([]);
  expect(visible("sp")).toEqual([
    ["p1", [0, 3]],
    ["p3", [0, 3]],
  ]);
});

it("印は検索語を変えても保ち、絞り込みで先頭の行にカーソルを置き、印を付け外しできる", () => {
  const candidates = buildRemovalCandidates(response);
  const visible = (query: string) =>
    visibleRemovalCandidates(candidates, query).map(({ candidate }) => candidate.id);
  let selection = initialRemovalSelection("p2");
  expect(selection).toEqual({ query: "", marks: ["p2"], cursor: null, context: "p2" });
  selection = acceptRemovalCandidates(selection, candidates, visible(""), true);
  expect(selection).toEqual({ query: "", marks: ["p2"], cursor: "p2", context: "p2" });
  selection = filterRemovalSelection(selection, "shop", visible("shop"));
  expect(selection).toEqual({ query: "shop", marks: ["p2"], cursor: "p1", context: "p2" });
  selection = moveRemovalSelection(selection, visible("shop"), 1);
  expect(selection.cursor).toBe("p3");
  selection = moveRemovalSelection(selection, visible("shop"), 1);
  expect(selection.cursor).toBe("p1");
  selection = moveRemovalSelection(selection, visible("shop"), -1);
  expect(selection.cursor).toBe("p3");
  selection = toggleRemovalSelection(selection, visible("shop"));
  expect(selection.marks).toEqual(["p2", "p3"]);
  selection = toggleRemovalSelection(selection, visible("shop"));
  expect(selection.marks).toEqual(["p2"]);
  selection = pickRemovalSelection(selection, "p1");
  expect(selection).toMatchObject({ cursor: "p1", marks: ["p2", "p1"] });
  expect(selectedRemovalIds(selection, candidates)).toEqual(["p1", "p2"]);
});

it("候補が入れ替わったら無くなった印を外し、残ったカーソルを保ち、無ければ先頭を選ぶ", () => {
  const candidates = buildRemovalCandidates(response);
  const visible = (query: string) =>
    visibleRemovalCandidates(candidates, query).map(({ candidate }) => candidate.id);
  const selection = {
    query: "",
    marks: ["p1", "p2"],
    cursor: "p2",
    context: "p2",
  };
  const next = buildRemovalCandidates({
    ...response,
    projects: response.projects.filter((project) => project.id !== "p2"),
  });
  const nextVisible = visibleRemovalCandidates(next, "").map(({ candidate }) => candidate.id);
  expect(acceptRemovalCandidates(selection, next, nextVisible, false)).toEqual({
    query: "",
    marks: ["p1"],
    cursor: "p1",
    context: "p2",
  });
  const first = acceptRemovalCandidates(
    { query: "", marks: [], cursor: null, context: "p2" },
    candidates,
    visible(""),
    true,
  );
  expect(first.cursor).toBe("p2");
  const noContext = acceptRemovalCandidates(
    { query: "", marks: [], cursor: null, context: "missing" },
    candidates,
    visible(""),
    true,
  );
  expect(noContext.cursor).toBe("p1");
  expect(acceptRemovalCandidates(selection, candidates, [], false).cursor).toBeNull();
});

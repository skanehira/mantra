import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { ImprovementDetail, ImprovementItem } from "../../../shared/api/improvements";
import { createImprovementsStore, ImprovementApiError } from "../../lib/improvements-api";
import { createMemoryNavigation } from "../phone.test-support";
import { ImprovementScreen, ImprovementsRow } from "./ImprovementScreens";

afterEach(cleanup);

const item = (id: string, state: ImprovementItem["state"]): ImprovementItem => ({
  id,
  kind: "add",
  target: "harness",
  project: null,
  title: id,
  lessonStatement: "教訓",
  stage: null,
  evidenceCount: 2,
  loosensVerification: false,
  state,
  error: null,
  revertError: null,
  regenerating: false,
  createdAt: 1,
});

it("一覧の改善案の行は、レビュー待ちと反映の失敗だけを数え、押すと改善案の一覧を開く", async () => {
  let receive: (() => void) | undefined;
  const list = vi
    .fn()
    .mockResolvedValueOnce([item("a", "open"), item("b", "failed"), item("c", "applying")])
    .mockResolvedValueOnce([item("c", "applying")]);
  const store = createImprovementsStore({
    api: { list, detail: vi.fn() },
    subscribe: (_topic, listener) => {
      receive = listener;
      return () => {};
    },
  });
  const open = vi.fn();
  await act(async () => {
    render(<ImprovementsRow store={store} navigation={{ open }} />);
  });
  fireEvent.click(screen.getByRole("button", { name: "改善案 2 件レビューを待っています" }));
  expect(open).toHaveBeenCalledWith("/improvements");
  await act(async () => receive?.());
  expect(screen.queryByRole("button")).toBeNull();
  expect(list).toHaveBeenCalledTimes(2);
});

const detail: ImprovementDetail = {
  ...item("i1", "open"),
  title: "設計の規約に索引の確認を足す",
  body: "索引の確認を足す",
  justification: null,
  repository: "owner/harness",
  defaultBranch: "main",
  headCommit: "head-1",
  appliedCommit: null,
  lesson: {
    id: "L",
    statement: "検索を足す設計では索引を確かめる",
    appliesWhen: "検索を足すとき",
    kind: "missing_viewpoint",
    ruleStatus: "absent",
    direction: "short",
    firstFailedStage: "design",
    target: "harness",
    project: null,
    status: "proposed",
    strength: "none",
    appliedAt: null,
    dismissedAt: null,
    evidence: [],
  },
  files: [],
  rejectReason: null,
  rejectCategory: null,
  rejectedBy: null,
  duplicateOf: null,
  revisionNote: null,
  replacedBy: null,
  watchResult: null,
  reverts: null,
  issueDraft: null,
  createdIssue: null,
  sukunaProject: null,
  judgments: [],
};

async function openDetail(apply: () => Promise<unknown>) {
  const api = {
    list: vi.fn(async () => []),
    detail: vi.fn(async () => detail),
    apply: vi.fn(apply),
    reject: vi.fn(async () => ({ state: "rejected" })),
    regenerate: vi.fn(async () => ({})),
    round: vi.fn(async () => ({})),
    settings: vi.fn(),
  };
  const flash = vi.fn();
  const navigation = createMemoryNavigation("/improvements");
  navigation.open("/improvements/i1");
  const replace = vi.spyOn(navigation, "replace");
  await act(async () => {
    render(
      <ImprovementScreen
        id="i1"
        navigation={navigation}
        services={{
          api,
          subscribe: () => () => {},
          count: createImprovementsStore({ api, subscribe: () => () => {} }),
          formatTime: String,
          flash,
        }}
      />,
    );
  });
  await screen.findByRole("heading", { name: detail.title });
  return { api, flash, replace, navigation };
}

it("スマホの反映が 409 で断られたら、詳細に留まって変わったことを出し、改善案を読み直す", async () => {
  const view = await openDetail(async () => {
    throw new ImprovementApiError(409, "conflict", "改善案が変わりました。");
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "反映する" }));
  });
  expect([
    view.flash.mock.calls,
    view.replace.mock.calls,
    view.api.detail.mock.calls.length,
  ]).toEqual([[["改善案が変わったので、読み直しました。もう一度確かめてください"]], [], 2]);
});

it("スマホで却下のシートに理由を書いて却下すると、却下を送って改善案の一覧へ戻る", async () => {
  const view = await openDetail(async () => ({}));
  fireEvent.click(screen.getByRole("button", { name: "却下する" }));
  const sheet = screen.getByRole("dialog", { name: "却下する理由" });
  fireEvent.change(within(sheet).getByRole("textbox", { name: "却下する理由" }), {
    target: { value: "要らない" },
  });
  await act(async () => {
    fireEvent.click(within(sheet).getByRole("button", { name: "却下する" }));
  });
  const back = view.navigation.current();
  act(() => view.navigation.back());
  expect([
    view.api.reject.mock.calls,
    back,
    view.navigation.current(),
    view.flash.mock.calls,
  ]).toEqual([[["i1", "要らない"]], "/improvements", "/", [["却下しました"]]]);
});

it("スマホで却下を送れなかったら、シートを開いたまま書いた理由を残し、シートの中に送れなかったことを出す", async () => {
  const view = await openDetail(async () => ({}));
  view.api.reject.mockRejectedValueOnce(
    new ImprovementApiError(409, "conflict", "改善案が変わりました。"),
  );
  fireEvent.click(screen.getByRole("button", { name: "却下する" }));
  const sheet = screen.getByRole("dialog", { name: "却下する理由" });
  const reason = within(sheet).getByRole("textbox", { name: "却下する理由" });
  fireEvent.change(reason, { target: { value: "要らない" } });
  await act(async () => {
    fireEvent.click(within(sheet).getByRole("button", { name: "却下する" }));
  });
  expect([
    within(sheet).getByText("送れませんでした: 改善案が変わりました。").textContent,
    (reason as HTMLTextAreaElement).value,
    view.navigation.current(),
    view.flash.mock.calls,
  ]).toEqual(["送れませんでした: 改善案が変わりました。", "要らない", "/improvements/i1", []]);
});

it("（US-089）スマホの却下のシートは、理由を書くまで却下できず、書くと却下できる", async () => {
  await openDetail(async () => ({}));
  fireEvent.click(screen.getByRole("button", { name: "却下する" }));
  const sheet = screen.getByRole("dialog", { name: "却下する理由" });
  expect(within(sheet).getByRole("button", { name: "理由を書くと却下できる" })).toBeDisabled();
  fireEvent.change(within(sheet).getByRole("textbox", { name: "却下する理由" }), {
    target: { value: "置き場所が違う" },
  });
  expect(within(sheet).getByRole("button", { name: "却下する" })).toBeEnabled();
});

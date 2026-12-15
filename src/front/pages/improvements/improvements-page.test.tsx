import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { ImprovementDetail, ImprovementItem } from "../../../shared/api/improvements";
import type { ImprovementView } from "../../../shared/settings/improvement";
import { Layout } from "../../buffer/Layout";
import { BufferController } from "../../buffer/controller";
import { createImprovementsStore, ImprovementApiError } from "../../lib/improvements-api";
import { ImprovementsPage, loadImprovementsScreen } from "./improvements-page";

afterEach(cleanup);

const item: ImprovementItem = {
  id: "i1",
  kind: "add",
  target: "project",
  project: { id: "p", name: "在庫" },
  title: "設計の規約に索引の確認を足す",
  lessonStatement: "検索を足す設計では索引を確かめる",
  stage: null,
  evidenceCount: 2,
  loosensVerification: false,
  state: "open",
  error: null,
  revertError: null,
  regenerating: false,
  createdAt: 1,
};
const detail: ImprovementDetail = {
  ...item,
  body: "索引の確認を足す",
  justification: null,
  repository: "在庫",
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
    target: "project",
    project: { id: "p", name: "在庫" },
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

async function open(
  apply: (id: string, head: string | null) => Promise<unknown>,
  place?: Parameters<typeof ImprovementsPage>[0]["place"],
  served: {
    list?: ImprovementItem[];
    detail?: (id: string) => Promise<ImprovementDetail>;
    round?: ImprovementView;
  } = {},
) {
  let current = detail;
  const api = {
    list: vi.fn(async () => served.list ?? [item]),
    detail: vi.fn(async (id: string) => (served.detail ? served.detail(id) : current)),
    apply: vi.fn(apply),
    reject: vi.fn(async () => ({})),
    regenerate: vi.fn(async () => ({})),
    round: vi.fn(async () => ({})),
  };
  const round = served.round;
  const store = createImprovementsStore({
    api,
    subscribe: () => () => {},
    autoSelect: true,
    settings: round ? async () => round : undefined,
  });
  const controller = new BufferController({ url: "/improvements", navigate: vi.fn() });
  const notify = vi.spyOn(controller, "notify");
  await act(async () => {
    render(
      <Layout
        controller={controller}
        main={
          <ImprovementsPage
            controller={controller}
            store={store}
            api={api}
            formatTime={String}
            place={place}
          />
        }
      />,
    );
  });
  await screen.findByRole("heading", { name: item.title, level: 2 });
  return {
    api,
    controller,
    store,
    notify,
    serve: (next: ImprovementDetail) => {
      current = next;
    },
  };
}

it("反映するで操作の節に確認を出し、y で表示中のコミットを付けて送り、応答の後に読み直して反映中の文を出す", async () => {
  const view = await open(async () => ({ state: "applying" }));
  fireEvent.click(screen.getByRole("button", { name: "反映する" }));
  const confirm = screen.getByRole("alertdialog", { name: "確認" });
  expect(
    within(confirm).getByText(
      "在庫 の main ブランチへ「設計の規約に索引の確認を足す」を commit・push しますか? 取り消せません。",
    ),
  ).toBeVisible();
  await waitFor(() =>
    expect(within(confirm).getByRole("button", { name: "いいえ (n)" })).toHaveFocus(),
  );
  view.serve({ ...detail, state: "applying" });
  await act(async () => {
    fireEvent.keyDown(within(confirm).getByRole("button", { name: "いいえ (n)" }), { key: "y" });
  });
  expect(view.api.apply.mock.calls).toEqual([["i1", "head-1"]]);
  expect(
    await screen.findByText("反映しています: 在庫 の main へ commit・push しています"),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "反映する" })).toBeNull();
});

it("反映の要求が 409 で断られたら、改善案が変わったことを知らせてボタンの並びに戻す", async () => {
  const view = await open(async () => {
    throw new ImprovementApiError(409, "conflict", "改善案が変わりました。");
  });
  fireEvent.click(screen.getByRole("button", { name: "反映する" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "はい (y)" }));
  });
  await screen.findByRole("button", { name: "反映する" });
  expect(view.notify).toHaveBeenCalledWith(
    "改善案が変わったので、読み直しました。もう一度確かめてください",
    "error",
  );
});

it("今すぐまとめるを押すと、確認なしで回を始める要求を送る", async () => {
  const view = await open(async () => ({}));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "今すぐまとめる" }));
  });
  expect(view.api.round).toHaveBeenCalledTimes(1);
});

it("回が手順を進めているあいだは、まとめる回の枠に、いまの手順の文と件数と割合、進捗の棒を出す", async () => {
  await open(async () => ({}), undefined, {
    round: {
      enabled: true,
      provider: "claude",
      providerSaved: false,
      personalRepository: "",
      personalPaths: "",
      sukunaProject: null,
      state: {
        lastStartedAt: 1,
        lastFinishedAt: null,
        lastKind: "manual",
        lastFullStartedAt: 1,
        running: true,
        lastError: null,
        progress: { step: "propose", done: 3, total: 8 },
      },
    },
  });
  const bar = screen.getByRole("progressbar", { name: "進捗" });
  expect([
    screen.getByText("まとめています。終わると一覧を読み直します").textContent,
    bar.previousElementSibling?.textContent,
    bar.getAttribute("aria-valuenow"),
  ]).toEqual([
    "◌まとめています。終わると一覧を読み直します",
    "改善案を作っています　3 / 8 件 · 37.50%",
    "37.5",
  ]);
});

it("回を始める要求が断られたら、応答のメッセージをエラーのメッセージに出す", async () => {
  const view = await open(async () => ({}));
  view.api.round.mockRejectedValueOnce(
    new ImprovementApiError(
      409,
      "conflict",
      "回が動いています。終わってから、もう一度始めてください",
    ),
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "今すぐまとめる" }));
  });
  expect(view.notify.mock.calls).toEqual([
    ["回が動いています。終わってから、もう一度始めてください", "error"],
  ]);
});

it("Space q を押すと、改善案には質問と指示を付けられないことを出す", async () => {
  const view = await open(async () => ({}));
  const card = screen.getByRole("button", { name: /設計の規約に索引の確認を足す 在庫/ });
  act(() => card.focus());
  await act(async () => {
    fireEvent.keyDown(card, { key: " ", code: "Space" });
    fireEvent.keyDown(card, { key: "q", code: "KeyQ" });
  });
  expect(view.notify).toHaveBeenCalledWith(
    "改善案には質問と指示を付けられません。直してほしい点は「直す点を書いて作り直す」で書きます",
    "error",
  );
});

it("確認を出したままフォーカスが確認の外へ出ると、確認を消し、y を押しても送らない", async () => {
  const view = await open(async () => ({}));
  fireEvent.click(screen.getByRole("button", { name: "反映する" }));
  const no = await screen.findByRole("button", { name: "いいえ (n)" });
  await waitFor(() => expect(no).toHaveFocus());
  const card = screen.getByRole("button", { name: /設計の規約に索引の確認を足す 在庫/ });
  act(() => card.focus());
  expect(screen.queryByRole("alertdialog", { name: "確認" })).toBeNull();
  await act(async () => {
    fireEvent.keyDown(card, { key: "y" });
  });
  expect([view.api.apply.mock.calls, document.activeElement]).toEqual([[], card]);
});

it("却下するで入力欄を開き、書いた理由を送ると却下を送って、題の下に却下の文を出す", async () => {
  const view = await open(async () => ({}));
  fireEvent.click(screen.getByRole("button", { name: "却下する" }));
  expect(view.controller.snapshot().prompt?.label).toBe("却下の理由");
  view.serve({ ...detail, state: "rejected" });
  await act(async () => {
    await view.controller.submitPrompt("要らない");
  });
  expect(view.api.reject.mock.calls).toEqual([["i1", "要らない"]]);
  expect(
    await screen.findByText(
      "却下しました。この教訓は、別々の会話の根拠が 2 件そろうまで改善案になりません",
    ),
  ).toBeVisible();
});

it("画面に戻ったときは、覚えておいたフォーカスの場所 (詳細) に戻し、選び直すと場所を覚える", async () => {
  const remember = vi.fn();
  const view = await open(async () => ({}), {
    remembered: { selected: "i1", area: "detail" },
    remember,
  });
  (document.activeElement as HTMLElement | null)?.blur();
  await act(async () => {
    view.controller.focus("main");
  });
  const detailPane = document.querySelector("[data-improvement-detail]")!;
  expect(detailPane.contains(document.activeElement)).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: /設計の規約に索引の確認を足す 在庫/ }));
  expect(remember).toHaveBeenLastCalledWith({ selected: "i1", area: "detail" });
});

it("ウィンドウがフォーカスを失っただけなら、確認を出したままにする", async () => {
  await open(async () => ({}));
  fireEvent.click(screen.getByRole("button", { name: "反映する" }));
  const no = await screen.findByRole("button", { name: "いいえ (n)" });
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  fireEvent.blur(no, { relatedTarget: null });
  hasFocus.mockRestore();
  expect(screen.getByRole("alertdialog", { name: "確認" })).toBeVisible();
});

it("作り直しが失敗したと読み直したら、作り直し中の文をやめて操作の節を戻す", async () => {
  const view = await open(async () => ({}));
  fireEvent.click(screen.getByRole("button", { name: "直す点を書いて作り直す" }));
  await act(async () => {
    await view.controller.submitPrompt("例を足して");
  });
  expect(await screen.findByText("作り直しています。できると一覧に出ます")).toBeVisible();
  view.serve({ ...detail, error: "作り直せませんでした: 期限切れ" });
  await act(async () => {
    await view.store.reload();
  });
  expect(screen.getByRole("button", { name: "反映する" })).toBeVisible();
  expect(screen.getByText("作り直しに失敗しました: 期限切れ")).toBeVisible();
});

function screenApi(items: ImprovementItem[]) {
  return {
    list: vi.fn(async () => items),
    detail: vi.fn(async () => detail),
    apply: vi.fn(async () => ({})),
    reject: vi.fn(async () => ({})),
    regenerate: vi.fn(async () => ({})),
    round: vi.fn(async () => ({})),
    settings: vi.fn(),
  };
}

async function openScreen(items: ImprovementItem[]) {
  const controller = new BufferController({ url: "/improvements", navigate: vi.fn() });
  const loaded = await loadImprovementsScreen({
    controller,
    api: screenApi(items),
    subscribe: () => () => {},
    formatTime: String,
    id: undefined,
    place: { remembered: null, remember: vi.fn() },
  });
  await act(async () => {
    render(<Layout controller={controller} main={loaded.content} />);
  });
}

it("画面を開くと、一覧と最初の改善案を読み込んでから、フォーカスを一覧の最初のカードに置く", async () => {
  await openScreen([item]);
  expect(screen.getByRole("button", { name: /設計の規約に索引の確認を足す 在庫/ })).toHaveFocus();
});

it("改善案が 0 件なら、開いたときのフォーカスを「今すぐまとめる」ではなく一覧に置く", async () => {
  await openScreen([]);
  expect(document.querySelector("[data-improvement-list]")).toHaveFocus();
});

it.each([
  ["カード", (card: HTMLElement) => card],
  [
    "一覧の枠",
    (_card: HTMLElement) => document.querySelector<HTMLElement>("[data-improvement-list]")!,
  ],
] as const)(
  "クリックでフォーカスが%sに移ってカードを選ぶと、選んだ改善案の詳細を読み込んでから、フォーカスを詳細の最初のボタンへ移す",
  async (_name, focused) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const second: ImprovementItem = { ...item, id: "i2", title: "レビューの観点に索引を足す" };
    await open(async () => ({}), undefined, {
      list: [item, second],
      detail: async (id) => {
        if (id !== "i2") return detail;
        await held;
        return { ...detail, ...second };
      },
    });
    const card = screen.getByRole("button", { name: /レビューの観点に索引を足す 在庫/ });
    act(() => focused(card).focus());
    fireEvent.click(card);
    await act(async () => {
      await new Promise(requestAnimationFrame);
    });
    await act(async () => {
      release();
      await held;
    });
    await screen.findByRole("heading", { name: second.title, level: 2 });
    expect(screen.getByRole("button", { name: "反映する" })).toHaveFocus();
  },
);

it.each([
  [
    "操作中のウィンドウが主のウィンドウから離れる",
    (view: Awaited<ReturnType<typeof open>>, card: HTMLElement) => {
      view.controller.update({ active: "tree" });
      return card;
    },
  ],
  [
    "h で一覧へ戻る",
    (_view: Awaited<ReturnType<typeof open>>, card: HTMLElement) => {
      fireEvent.keyDown(card, { key: "h" });
      return card;
    },
  ],
  [
    "k で前のカードへ移る",
    (_view: Awaited<ReturnType<typeof open>>, card: HTMLElement) => {
      HTMLElement.prototype.scrollIntoView = () => {};
      fireEvent.keyDown(card, { key: "k" });
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
      return screen.getByRole("button", { name: /設計の規約に索引の確認を足す 在庫/ });
    },
  ],
] as const)(
  "詳細の読み込み中に%sと、読み込んだ後も詳細へフォーカスを移さない",
  async (_name, leave) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const second: ImprovementItem = { ...item, id: "i2", title: "レビューの観点に索引を足す" };
    const view = await open(async () => ({}), undefined, {
      list: [item, second],
      detail: async (id) => {
        if (id !== "i2") return detail;
        await held;
        return { ...detail, ...second };
      },
    });
    const card = screen.getByRole("button", { name: /レビューの観点に索引を足す 在庫/ });
    act(() => card.focus());
    fireEvent.click(card);
    let stays!: HTMLElement;
    act(() => {
      stays = leave(view, card);
    });
    await act(async () => {
      release();
      await held;
    });
    await screen.findByRole("heading", { name: second.title, level: 2 });
    expect(stays).toHaveFocus();
  },
);

it("詳細の読み込み中に、選んだカードとは別のカードで l を押すと、読み込んだ後にフォーカスを詳細の最初のボタンへ移す", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const second: ImprovementItem = { ...item, id: "i2", title: "レビューの観点に索引を足す" };
  await open(async () => ({}), undefined, {
    list: [item, second],
    detail: async (id) => {
      if (id !== "i2") return detail;
      await held;
      return { ...detail, ...second };
    },
  });
  const card = screen.getByRole("button", { name: /レビューの観点に索引を足す 在庫/ });
  act(() => card.focus());
  fireEvent.click(card);
  const other = screen.getByRole("button", { name: /設計の規約に索引の確認を足す 在庫/ });
  act(() => other.focus());
  fireEvent.keyDown(other, { key: "l" });
  await act(async () => {
    release();
    await held;
  });
  await screen.findByRole("heading", { name: second.title, level: 2 });
  expect(screen.getByRole("button", { name: "反映する" })).toHaveFocus();
});

it.each([
  ["選んだ改善案の詳細を読み込めなかった", false],
  ["読み込めなかった改善案のカードをもう一度選んだ", true],
] as const)("%s後は、読み直しで詳細が出ても、フォーカスを詳細へ移さない", async (_name, again) => {
  let failing = true;
  const second: ImprovementItem = { ...item, id: "i2", title: "レビューの観点に索引を足す" };
  const view = await open(async () => ({}), undefined, {
    list: [item, second],
    detail: async (id) => {
      if (id !== "i2") return detail;
      if (failing) throw new ImprovementApiError(500, "internal", "改善案を読み込めませんでした。");
      return { ...detail, ...second };
    },
  });
  const card = screen.getByRole("button", { name: /レビューの観点に索引を足す 在庫/ });
  act(() => card.focus());
  fireEvent.click(card);
  await screen.findByText("改善案を読み込めませんでした。");
  if (again) fireEvent.click(card);
  failing = false;
  let releaseList!: () => void;
  const listHeld = new Promise<void>((resolve) => {
    releaseList = resolve;
  });
  view.api.list.mockImplementation(async () => {
    await listHeld;
    return [item, second];
  });
  let reloading!: Promise<void>;
  await act(async () => {
    reloading = view.store.reload();
  });
  await screen.findByRole("heading", { name: second.title, level: 2 });
  await act(async () => {
    releaseList();
    await reloading;
  });
  expect(card).toHaveFocus();
});

it("キーの案内は、フォーカスが一覧にあれば一覧の操作を、詳細にあれば詳細の操作を出す", async () => {
  await open(async () => ({}));
  const list = "j / k　改善案を選ぶ　　Enter　開く　　l　詳細へ";
  const detailKeys = "Tab　次のボタン　　Enter　押す　　j / k　スクロール　　h　一覧へ";
  const hint = (text: string) =>
    screen.getByText((_, element) => element?.textContent === text && !element.children.length);
  act(() => screen.getByRole("button", { name: /設計の規約に索引の確認を足す 在庫/ }).focus());
  expect(hint(list)).toBeVisible();
  act(() => screen.getByRole("button", { name: "反映する" }).focus());
  expect(hint(detailKeys)).toBeVisible();
});

it("「変えるファイル」のパスを押すと、25 行を超えて畳んだそのファイルの差分を開いてスクロールする", async () => {
  const lines = Array.from({ length: 30 }, (_, index) => ({
    kind: "add" as const,
    oldNo: null,
    newNo: index + 1,
    text: `行${index + 1}`,
  }));
  const file = {
    path: "docs/rule.md",
    status: "modified" as const,
    binary: false,
    hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 30, lines }],
  };
  const scroll = vi.fn();
  HTMLElement.prototype.scrollIntoView = scroll;
  try {
    await open(async () => ({}), undefined, { detail: async () => ({ ...detail, files: [file] }) });
    fireEvent.click(screen.getByRole("button", { name: /docs\/rule\.md/ }));
    expect([
      screen.getByText("+行30"),
      scroll.mock.contexts.map((element) => (element as HTMLElement).id),
    ]).toEqual([expect.any(HTMLElement), ["improvement-file-docs%2Frule.md"]]);
  } finally {
    delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
  }
});

it("（US-089）却下の入力欄で理由を書かずに送ると、却下を送らずに理由を書くよう知らせる", async () => {
  const view = await open(async () => ({}));
  fireEvent.click(screen.getByRole("button", { name: "却下する" }));
  expect(view.controller.snapshot().prompt?.target).toBe(
    "書いた理由は改善案に残り、AI が教訓の拾い方と改善案の作り方を直すのに使う",
  );
  await act(async () => {
    await view.controller.submitPrompt("  ");
  });
  expect([view.api.reject.mock.calls, view.notify.mock.calls]).toEqual([
    [],
    [["却下の理由を書いてください", "error"]],
  ]);
});

it("戻す改善案は、理由を書かずに却下すると null を送る", async () => {
  const revert = { ...detail, kind: "revert" as const, reverts: { id: "r", title: "前" } };
  const view = await open(async () => ({}), undefined, {
    list: [{ ...item, kind: "revert" }],
    detail: async () => revert,
  });
  fireEvent.click(screen.getByRole("button", { name: "却下する" }));
  await act(async () => {
    await view.controller.submitPrompt("");
  });
  expect(view.api.reject.mock.calls).toEqual([["i1", null]]);
});

const issueDetail: ImprovementDetail = {
  ...detail,
  target: "sukuna",
  project: null,
  repository: "sukuna",
  defaultBranch: null,
  headCommit: null,
  issueDraft: { kind: "enhancement", body: "## いま困っていること\n検査を待たない" },
  sukunaProject: { id: "s", name: "sukuna" },
};

it("issue の下書きの改善案は、確認の文で issue を作る先を出し、はいでコミットを付けずに送って、作った issue の番号を出す", async () => {
  let shown = issueDetail;
  const view = await open(async () => ({ state: "applied" }), undefined, {
    list: [{ ...item, target: "sukuna", project: null }],
    detail: async () => shown,
  });
  expect(screen.getByText("反映すると、sukuna に精査待ちの issue を作ります。")).toBeVisible();
  expect(screen.getByText("検査を待たない")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "反映する" }));
  expect(
    screen.getByText(
      "sukuna に issue「設計の規約に索引の確認を足す」を作りますか? issue は精査待ちで作ります。",
    ),
  ).toBeVisible();
  shown = {
    ...issueDetail,
    state: "applied",
    createdIssue: { id: "I", projectId: "s", number: 362 },
  };
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "はい (y)" }));
  });
  expect(view.api.apply.mock.calls).toEqual([["i1", null]]);
  const navigate = vi.spyOn(view.controller, "navigate");
  fireEvent.click(await screen.findByRole("button", { name: "#362" }));
  expect(navigate).toHaveBeenCalledWith("/issues/I");
});

it("基準を直す案の判断の記録を押すと、一覧に無い改善案も詳細に開き、一覧にカードを出す", async () => {
  const criteria: ImprovementDetail = {
    ...issueDetail,
    kind: "criteria",
    stage: "propose",
    lesson: null,
    lessonStatement: null,
    judgments: [
      {
        improvementId: "old",
        title: "古い案",
        kind: "excluded",
        category: "duplicate",
        note: "同じ",
      },
    ],
  };
  const excluded: ImprovementDetail = {
    ...detail,
    id: "old",
    title: "古い案",
    state: "rejected",
    rejectedBy: "ai",
    rejectCategory: "duplicate",
    rejectReason: "同じ(重複の相手: i1)",
    duplicateOf: { id: "i1", title: "設計の規約に索引の確認を足す" },
  };
  await open(async () => ({}), undefined, {
    list: [{ ...item, kind: "criteria" }],
    detail: async (id) => (id === "old" ? excluded : criteria),
  });
  expect(screen.getByText("判断の記録 1 件")).toBeVisible();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /AI: ほかの案と重複/ }));
  });
  expect(
    await screen.findByText("AI が除外しました (ほかの案と重複): 同じ(重複の相手: i1)"),
  ).toBeVisible();
  expect(document.querySelector('[data-improvement-card="old"]')).not.toBeNull();
  expect(screen.queryByRole("button", { name: "反映する" })).toBeNull();
  expect(screen.getByText("重複の相手の改善案")).toBeVisible();
});

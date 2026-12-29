import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { StatsResponse, StatsRow } from "../../../shared/api/stats";
import { Layout } from "../../buffer/Layout";
import { BufferController } from "../../buffer/controller";
import { layoutRects } from "../../buffer/window-layout";
import { press } from "../../items/item-window.test-support";
import type { StatsApi } from "../../lib/stats-api";
import { createStatsScreens } from "../../lib/stats-workspace";
import type { StatsPlace } from "./stats-page";
import type { StatsConditions } from "./stats-state";

afterEach(cleanup);

const minute = 60_000;
const w1 = "01J00000000000000000000001";
const w2 = "01J00000000000000000000002";
function row(
  key: string,
  name: string,
  durationMs: number,
  extra: Partial<StatsRow> = {},
): StatsRow {
  return {
    key,
    name,
    count: 2,
    durationMs,
    tokens: 0,
    percentiles: { p25: minute, p50: 2 * minute, p75: 3 * minute, p90: 4 * minute },
    previous: null,
    maxMs: 4 * minute,
    parts: { think: durationMs, tool: 0, agent: 0, background: 0 },
    calls: [],
    items: [],
    ...extra,
  };
}
function response(rows: StatsRow[], extra: Partial<StatsResponse> = {}): StatsResponse {
  return {
    group: "category",
    from: 0,
    to: 1,
    aggregatedAt: null,
    total: {
      count: rows.reduce((sum, value) => sum + value.count, 0),
      durationMs: rows.reduce((sum, value) => sum + value.durationMs, 0),
      previousDurationMs: null,
      tokens: rows.reduce((sum, value) => sum + value.tokens, 0),
    },
    unknownCount: 0,
    noRecordCount: 0,
    rows,
    ...extra,
  };
}
const review = row("review", "レビュー", 90 * minute, {
  calls: [
    {
      conversationId: "c1",
      conversationTitle: "#7 在庫",
      seq: 4,
      tool: "Bash",
      text: "vp test --run",
      count: 1,
      durationMs: 3 * minute,
    },
  ],
});
const test = row("test", "テスト", 30 * minute);
const read = row("read", "調べる", 10 * minute);

async function open(
  serve: (conditions: StatsConditions) => Promise<StatsResponse>,
  url = "/stats",
  options: {
    place?: Parameters<typeof createStatsScreens>[0]["place"];
    before?: (controller: BufferController) => void;
    aggregate?: StatsApi["aggregate"];
  } = {},
) {
  const api = {
    stats: vi.fn(serve),
    aggregate: vi.fn<StatsApi["aggregate"]>(options.aggregate ?? (async () => {})),
    workspaces: vi.fn<StatsApi["workspaces"]>(async () => [
      { id: w1, name: "仕事", projects: [{ id: "p1", name: "在庫" }] },
      { id: w2, name: "個人開発", projects: [{ id: "p2", name: "家計簿" }] },
    ]),
  };
  const navigate = vi.fn();
  const replaceViewUrl = vi.fn();
  const controller = new BufferController({ url, navigate, replaceViewUrl });
  const screens = createStatsScreens({
    controller,
    api,
    place: options.place ?? { remembered: () => null, remember: () => {} },
  });
  options.before?.(controller);
  const screenContent = await screens.load(url.split("?")[1]);
  const shown = await act(async () =>
    render(<Layout controller={controller} main={screenContent.content} />),
  );
  return { api, navigate, replaceViewUrl, screens, controller, screenContent, shown };
}
const focused = () => document.activeElement as HTMLElement;
const keys = (...list: string[]) => {
  for (const key of list) act(() => press(focused(), key));
};
const selectedRow = () =>
  document.querySelector('[data-stats-row][aria-current="true"]')?.getAttribute("data-stats-row");
const registerHome = (controller: BufferController) =>
  controller.actions.register({
    name: "home",
    label: "一覧",
    group: "開く・戻る",
    where: "どこでも",
    run: () => void controller.navigate("/"),
  });
const mixedRow = (name: string) =>
  row("review", name, 40 * minute, {
    items: [
      {
        conversationId: "c1",
        conversationTitle: "#7 在庫",
        seq: 4,
        title: "在庫の一覧を作る",
        durationMs: 40 * minute,
        tokens: 0,
        endedAt: 0,
        parts: {
          think: 10 * minute,
          tool: 30 * minute,
          agent: 0,
          background: 0,
        },
      },
    ],
    calls: [
      {
        conversationId: "c1",
        conversationTitle: "#7 在庫",
        seq: 6,
        tool: "Bash",
        text: "vp test --run",
        count: 1,
        durationMs: 3 * minute,
      },
    ],
  });

describe("統計の画面", () => {
  it("統計を読み込めないと失敗の文を出し、r を押すと同じ条件で読み直す", async () => {
    let fail = true;
    const view = await open(async () => {
      if (fail) throw new Error("つながりません");
      return response([review]);
    }, "/stats?group=category&days=30");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "統計を読み込めませんでした。r で読み直します。",
    );
    fail = false;
    keys("r");
    await screen.findByText("「レビュー」の内訳");
    expect(view.api.stats.mock.calls).toEqual([
      [{ group: "category", days: 30, workspaces: null, project: null }],
      [{ group: "category", days: 30, workspaces: null, project: null }],
    ]);
  });

  it("最後に集計した日時があるときは題名の行に「最終集計: MM/DD HH:mm」を出し、まだ集計していなければ「まだ集計していません」を出し、「今すぐ集計」のボタンに R の札を添える", async () => {
    const at = new Date(2026, 11, 21, 9, 5).getTime();
    const first = await open(async () => response([review], { aggregatedAt: at }));
    await screen.findByText("「レビュー」の内訳");
    expect({
      at: screen.getByText("最終集計: 12/21 09:05").textContent,
      button: screen.getByRole("button", { name: "今すぐ集計" }).textContent,
    }).toEqual({ at: "最終集計: 12/21 09:05", button: "今すぐ集計R" });
    first.shown.unmount();
    await open(async () => response([review], { aggregatedAt: null }));
    await screen.findByText("「レビュー」の内訳");
    expect(screen.getByText("まだ集計していません").textContent).toBe("まだ集計していません");
  });

  it("応答が届く前は題名の行に「最終集計: —」を出す", async () => {
    let answer: (data: StatsResponse) => void = () => {};
    await open(() => new Promise<StatsResponse>((resolve) => (answer = resolve)));
    expect(screen.getByText("最終集計: —").textContent).toBe("最終集計: —");
    await act(async () => answer(response([review], { aggregatedAt: 1000 })));
    await screen.findByText("「レビュー」の内訳");
  });

  it.each([
    { name: "「今すぐ集計」のボタン", trigger: "button" as const },
    { name: "R キー", trigger: "key" as const },
  ])(
    "$name を押すと集計中の表示になり、集計が終わると統計を読み直して新しい結果を出す",
    async ({ trigger }) => {
      let finishAggregate = () => {};
      let statsCalls = 0;
      const view = await open(
        async () => (statsCalls++ === 0 ? response([review]) : response([test])),
        "/stats?group=category&days=30",
        {
          aggregate: () =>
            new Promise<void>((resolve) => {
              finishAggregate = resolve;
            }),
        },
      );
      await screen.findByText("「レビュー」の内訳");
      act(() => {
        if (trigger === "button")
          fireEvent.click(screen.getByRole("button", { name: "今すぐ集計" }));
        else keys("R");
      });
      expect({
        aggregateCalls: view.api.aggregate.mock.calls.length,
        aggregating: screen.getByText("集計しています…").tagName,
        kept: screen.getByText("「レビュー」の内訳") !== null,
      }).toEqual({ aggregateCalls: 1, aggregating: "SPAN", kept: true });
      await act(async () => finishAggregate());
      await screen.findByText("「テスト」の内訳");
      expect({
        statsCalls: view.api.stats.mock.calls,
        aggregatingGone: screen.queryByText("集計しています…"),
      }).toEqual({
        statsCalls: [
          [{ group: "category", days: 30, workspaces: null, project: null }],
          [{ group: "category", days: 30, workspaces: null, project: null }],
        ],
        aggregatingGone: null,
      });
    },
  );

  it("「今すぐ集計」の要求に失敗すると「統計を読み込めませんでした。r で読み直します。」を出し、前の中身を消す", async () => {
    const view = await open(async () => response([review]), "/stats", {
      aggregate: async () => {
        throw new Error("失敗");
      },
    });
    await screen.findByText("「レビュー」の内訳");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "今すぐ集計" }));
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "統計を読み込めませんでした。r で読み直します。",
    );
    expect({
      kept: screen.queryByText("「レビュー」の内訳"),
      aggregateCalls: view.api.aggregate.mock.calls.length,
    }).toEqual({ kept: null, aggregateCalls: 1 });
  });

  it("r を押すと同じ条件で統計を読み直し、新しい結果を出す", async () => {
    let calls = 0;
    const view = await open(async () => (calls++ === 0 ? response([review]) : response([test])));
    await screen.findByText("「レビュー」の内訳");
    keys("r");
    await screen.findByText("「テスト」の内訳");
    expect(view.api.stats.mock.calls).toEqual([
      [{ group: "category", days: 7, workspaces: null, project: null }],
      [{ group: "category", days: 7, workspaces: null, project: null }],
    ]);
  });

  it("条件の行の欄で Ctrl+a / Ctrl+x を押すと、次 / 前の値で求め直して URL のクエリを置き換える", async () => {
    const view = await open(async () => response([review]));
    await screen.findByText("「レビュー」の内訳");
    keys("K", "l", "<C-a>");
    await waitFor(() => expect(view.api.stats).toHaveBeenCalledTimes(2));
    keys("<C-x>");
    await waitFor(() => expect(view.api.stats).toHaveBeenCalledTimes(3));
    expect({
      days: view.api.stats.mock.calls.map(([conditions]) => conditions.days),
      urls: view.replaceViewUrl.mock.calls.map(([url]) => url),
    }).toEqual({
      days: [7, 30, 7],
      urls: ["/stats?group=category&days=30", "/stats?group=category&days=7"],
    });
  });

  it("ワークスペースの欄の選択肢では最後の 1 つを外せず、Enter で選んだ範囲で求め直す", async () => {
    const view = await open(async () => response([review]));
    await screen.findByText("「レビュー」の内訳");
    keys("K", "l", "l", "<CR>", "<Space>", "j", "<Space>");
    const options = screen.getAllByRole("menuitemcheckbox");
    expect(
      options.map((option) => [option.textContent, option.getAttribute("aria-checked")]),
    ).toEqual([
      ["1仕事", "false"],
      ["2\uEAB2個人開発", "true"],
    ]);
    keys("<CR>");
    await waitFor(() => expect(view.api.stats).toHaveBeenCalledTimes(2));
    expect(view.api.stats.mock.calls[1]).toEqual([
      { group: "category", days: 7, workspaces: [w2], project: null },
    ]);
  });

  it("選んでいたプロジェクトが無いワークスペースに絞ると、プロジェクトを「すべて」に戻して求め直す", async () => {
    const view = await open(async () => response([review]), "/stats?project=p1");
    await screen.findByText("「レビュー」の内訳");
    keys("K", "l", "l", "<CR>", "<Space>", "<CR>");
    await waitFor(() => expect(view.api.stats).toHaveBeenCalledTimes(2));
    expect({
      sent: view.api.stats.mock.calls[1],
      urls: view.replaceViewUrl.mock.calls.map(([url]) => url),
    }).toEqual({
      sent: [{ group: "category", days: 7, workspaces: [w2], project: null }],
      urls: [`/stats?group=category&days=7&workspaces=${w2}`],
    });
  });

  it("前の期間に同じ分類のタスクが 10 件以上あると、左の表の p50 と p90 の横に差を出し、分布の列に前の期間の棒を重ねる", async () => {
    const compared = row("review", "レビュー", 90 * minute, {
      count: 10,
      previous: {
        count: 10,
        percentiles: { p25: minute, p50: 4 * minute, p75: 5 * minute, p90: 5 * minute },
      },
    });
    await open(async () => response([compared]));
    await screen.findByText("「レビュー」の内訳");
    const cells = document.querySelector('[data-stats-row="review"]')!.children;
    expect({
      p50: cells[4]!.textContent,
      p90: cells[5]!.textContent,
      bars: cells[6]!.querySelectorAll(":scope > span.relative").length,
    }).toEqual({ p50: "2分00秒 ↓2分00秒", p90: "4分00秒 ↓1分00秒", bars: 2 });
  });

  it("時間の図の凡例と右の欄の内訳には、タスクの分類のときは AI の考え中・ツール・サブエージェント・バックグラウンドタスク待ちの 4 つが、サブエージェントの種類のときは AI の考え中とツールの 2 つが出る", async () => {
    const category = row("review", "レビュー", 90 * minute, {
      parts: {
        think: 10 * minute,
        tool: 20 * minute,
        agent: 50 * minute,
        background: 10 * minute,
      },
    });
    const first = await open(async () => response([category]));
    await screen.findByText("「レビュー」の内訳");
    const legend = () =>
      [...(screen.getByText("幅が時間、色が内訳").parentElement?.children ?? [])].map(
        (element) => element.textContent,
      );
    const breakdown = (heading: string) =>
      [
        ...(screen
          .getByText(heading)
          .closest("h2")
          ?.parentElement?.querySelectorAll("div.grid > span > span.whitespace-nowrap") ?? []),
      ].map((element) => element.textContent);
    expect({ legend: legend(), breakdown: breakdown("「レビュー」の内訳") }).toEqual({
      legend: [
        "幅が時間、色が内訳",
        "AI の考え中",
        "ツール",
        "サブエージェント",
        "バックグラウンドタスク待ち",
      ],
      breakdown: ["AI の考え中", "ツール", "サブエージェント", "バックグラウンドタスク待ち"],
    });
    first.shown.unmount();
    const agent = row("review", "レビュー", 90 * minute, {
      parts: { think: 30 * minute, tool: 60 * minute },
    });
    await open(async () => response([agent], { group: "agent" }));
    await screen.findByText("「レビュー」の中");
    expect({ legend: legend(), breakdown: breakdown("「レビュー」の中") }).toEqual({
      legend: ["幅が時間、色が内訳", "AI の考え中", "ツール"],
      breakdown: ["AI の考え中", "ツール"],
    });
  });

  it("時間の長いタスクの行は、会話の題名の横に、いちばん時間を使った内訳の名前とタスクの時間に占める割合を出す", async () => {
    const withItem = row("review", "レビュー", 40 * minute, {
      items: [
        {
          conversationId: "c1",
          conversationTitle: "#7 在庫",
          seq: 4,
          title: "在庫の一覧を作る",
          durationMs: 40 * minute,
          tokens: 0,
          endedAt: 0,
          parts: {
            think: 10 * minute,
            tool: 30 * minute,
            agent: 0,
            background: 0,
          },
        },
      ],
    });
    await open(async () => response([withItem]));
    await screen.findByText("「レビュー」の内訳");
    const line = document.querySelector('[data-stats-side="0"] > span > span:nth-child(2)');
    expect(line?.textContent).toBe("#7 在庫ツール 75%");
  });

  it("要約、左の表の各行、右の欄の見出し、時間の長いタスクの行に、トークンを k・M・B で出す", async () => {
    const withTokens = [
      row("review", "レビュー", 90 * minute, {
        tokens: 798_900_000,
        items: [
          {
            conversationId: "c1",
            conversationTitle: "#7 在庫",
            seq: 4,
            title: "在庫の一覧を作る",
            durationMs: 40 * minute,
            tokens: 300_300_000,
            endedAt: 0,
            parts: {
              think: 10 * minute,
              tool: 30 * minute,
              agent: 0,
              background: 0,
            },
          },
        ],
      }),
      row("read", "調べる", 10 * minute, { tokens: 12_300 }),
    ];
    await open(async () =>
      response(withTokens, {
        total: {
          count: 4,
          durationMs: 100 * minute,
          previousDurationMs: null,
          tokens: 2_800_000_000,
        },
      }),
    );
    await screen.findByText("「レビュー」の内訳");
    expect({
      summary: screen.getByText("トークン 2.8B").textContent,
      rows: ["review", "read"].map(
        (key) => document.querySelector(`[data-stats-row="${key}"]`)!.children[3]!.textContent,
      ),
      heading: screen.getByText("「レビュー」の内訳").parentElement?.textContent,
      item: document.querySelector('[data-stats-side="0"]')!.children[2]!.textContent,
    }).toEqual({
      summary: "トークン 2.8B",
      rows: ["798.9M", "12.3k"],
      heading: "「レビュー」の内訳2 件、合計 1時間30分、最長 4分00秒、トークン 798.9M",
      item: "300.3M",
    });
  });

  it("選択の欄の条件を変えると、その条件で求め直し、選んでいた分類が新しい結果にもあれば選んだまま残す", async () => {
    let rows = [review, test, read];
    const view = await open(async () => response(rows));
    await screen.findByText("「レビュー」の内訳");
    keys("j");
    rows = [read, test];
    keys("K", "l", "<CR>", "j", "j", "<CR>");
    await waitFor(() => expect(view.api.stats).toHaveBeenCalledTimes(2));
    await screen.findByText("「テスト」の内訳");
    expect({
      selected: selectedRow(),
      url: view.replaceViewUrl.mock.calls.map(([url]) => url),
    }).toEqual({ selected: "test", url: ["/stats?group=category&days=90"] });
  });

  it("時間の長い呼び出しの行で Enter を押すと、その呼び出しの記録の行から会話を開き、Ctrl+o で統計の画面へ戻れるようにする", async () => {
    const twoCalls = row("review", "レビュー", 90 * minute, {
      calls: [review.calls[0]!, { ...review.calls[0]!, seq: 9 }],
    });
    const view = await open(async () => response([twoCalls]));
    await screen.findByText("「レビュー」の内訳");
    keys("l", "j", "<CR>");
    expect({
      opened: view.navigate.mock.calls,
      jumps: view.controller.positions.jumps(),
    }).toEqual({
      opened: [["/conversations/c1?seq=9"]],
      jumps: [{ url: "/stats", window: "main", line: 0, splitId: "w1" }],
    });
  });

  it.each([
    {
      name: "タスクの分類で前の期間に数えたものがある",
      data: response([review], {
        total: { count: 2, durationMs: 90 * minute, previousDurationMs: 100 * minute, tokens: 0 },
        unknownCount: 3,
      }),
      lines: [
        "2 件のタスクに 1時間30分かかりました",
        "前の 7 日より 10分短い。時間が分からない 3 件は数えていません。",
      ],
    },
    {
      name: "タスクの分類で前の期間に数えたものが無く、時間が分からないタスクも無い",
      data: response([review]),
      lines: ["2 件のタスクに 1時間30分かかりました"],
    },
    {
      name: "サブエージェントの種類",
      data: response([review], {
        group: "agent",
        total: { count: 2, durationMs: 90 * minute, previousDurationMs: 80 * minute, tokens: 0 },
        noRecordCount: 6,
      }),
      lines: [
        "サブエージェントの 2 回に 1時間30分かかりました",
        "前の 7 日より 10分長い。中の記録が無いサブエージェント 6 回は数えていません。",
      ],
    },
  ])("$name とき、要約の文を組み立てる", async ({ data, lines }) => {
    await open(async () => data);
    await screen.findByText(lines[0]!);
    expect(
      [...document.querySelectorAll("[data-stats-summary] p")].map((line) => line.textContent),
    ).toEqual(lines);
  });

  it.each([
    {
      name: "タスクの分類で何も無い",
      data: response([]),
      text: "直近 7 日に完了したタスクはありません。期間を広げると、前のタスクも数えます。",
    },
    {
      name: "時間が分からないタスクだけがある",
      data: response([], { unknownCount: 4 }),
      text: "直近 7 日に時間を数えられるタスクはありません。時間が分からない 4 件は数えていません。",
    },
    {
      name: "サブエージェントで中の記録が無い回だけがある",
      data: response([], { group: "agent", noRecordCount: 2 }),
      text: "直近 7 日に動いたサブエージェントはありません。中の記録が無いサブエージェント 2 回は数えていません。",
    },
  ])("$name とき、0 件の案内を出す", async ({ data, text }) => {
    await open(async () => data);
    const page = screen.getByRole("region", { name: "作業の統計" });
    expect((await within(page).findByRole("status")).textContent).toBe(text);
  });

  it("統計を開いたまま開き直すと、出している中身を残したまま、要約の 1 行目の右に「読み込んでいます…」を出して同じ条件で求め直す", async () => {
    let answer: (data: StatsResponse) => void = () => {};
    let calls = 0;
    const view = await open(
      () =>
        calls++ === 0
          ? Promise.resolve(response([review], { unknownCount: 1 }))
          : new Promise((resolve) => (answer = resolve)),
      "/stats?group=category&days=30",
    );
    await screen.findByText("「レビュー」の内訳");
    act(() => view.screens.open());
    const loading = screen.getByText("読み込んでいます…");
    expect({
      calls: view.api.stats.mock.calls,
      kept: screen.getByText("「レビュー」の内訳") !== null,
      loading: loading.tagName,
      beside: [
        loading.previousElementSibling?.previousElementSibling?.textContent,
        loading.previousElementSibling?.textContent,
      ],
    }).toEqual({
      calls: [
        [{ group: "category", days: 30, workspaces: null, project: null }],
        [{ group: "category", days: 30, workspaces: null, project: null }],
      ],
      kept: true,
      loading: "SPAN",
      beside: ["2 件のタスクに 1時間30分かかりました", "トークン 0"],
    });
    await act(async () => answer(response([test])));
    await screen.findByText("「テスト」の内訳");
  });

  it("URL のプロジェクトが選択肢に無ければ、絞り込みを残し、プロジェクトの欄に選択肢に無いプロジェクトとして出す", async () => {
    const view = await open(async () => response([review]), "/stats?project=pX");
    await screen.findByText("「レビュー」の内訳");
    expect({
      field: document.querySelector('[data-stats-field="3"]')?.textContent,
      sent: view.api.stats.mock.calls,
    }).toEqual({
      field: "登録の見つからないプロジェクト ▾",
      sent: [[{ group: "category", days: 7, workspaces: null, project: "pX" }]],
    });
  });

  it("条件の欄の選択肢をクリックすると、その値で求め直す", async () => {
    const view = await open(async () => response([review]));
    await screen.findByText("「レビュー」の内訳");
    fireEvent.click(screen.getByRole("button", { name: "直近 7 日 ▾" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "4直近 90 日" }));
    await waitFor(() => expect(view.api.stats).toHaveBeenCalledTimes(2));
    expect(view.api.stats.mock.calls[1]).toEqual([
      { group: "category", days: 90, workspaces: null, project: null },
    ]);
  });

  it.each([
    {
      name: "ツリーの「統計」か :stats で開く",
      before: (controller: BufferController) => void controller.navigate("/stats"),
    },
    { name: "URL を直接開く", before: undefined },
  ])(
    "前に覚えた行と場所があっても、$name と左の表の最初の行を選び、そこにフォーカスを置く",
    async ({ before }) => {
      await open(async () => response([review, test]), "/stats", {
        place: {
          remembered: () => ({ rowKey: "test", area: "side", side: 0 }),
          remember: () => {},
        },
        ...(before ? { before } : {}),
      });
      await screen.findByText("「レビュー」の内訳");
      await waitFor(() =>
        expect({
          selected: selectedRow(),
          focused: focused().getAttribute("data-stats-row"),
        }).toEqual({ selected: "review", focused: "review" }),
      );
    },
  );

  it("右の欄の行をクリックして会話を開いてから Ctrl+o で統計の画面へ戻ると、クリックした行にフォーカスを置く", async () => {
    const withCall = row("test", "テスト", 30 * minute, {
      calls: [
        { ...review.calls[0]!, seq: 8 },
        { ...review.calls[0]!, seq: 9 },
      ],
    });
    let stored: StatsPlace | null = null;
    const place = {
      remembered: () => stored,
      remember: (value: StatsPlace) => {
        stored = value;
      },
    };
    const first = await open(async () => response([review, withCall]), "/stats", { place });
    await screen.findByText("「レビュー」の内訳");
    keys("j");
    act(() => {
      fireEvent.click(document.querySelector('[data-stats-side="1"]')!);
    });
    first.shown.unmount();
    await first.controller.jumpBack();
    const back = await first.screens.load(undefined);
    await act(async () => {
      render(<Layout controller={first.controller} main={back.content} />);
    });
    await screen.findByText("「テスト」の内訳");
    await waitFor(() => expect(focused().getAttribute("data-stats-side")).toBe("1"));
  });

  it.each([
    {
      name: "条件の行",
      moves: ["j", "K"],
      expected: { row: "test", side: null },
      place: "左の表",
    },
    {
      name: "右の欄",
      moves: ["j", "l"],
      expected: { row: null, side: "0" },
      place: "右の欄",
    },
  ])(
    "統計で行を選び $name へ移ってから、ツリーで会話を開き Ctrl+o で戻ると、最後に選んだ行が選ばれ、$place にフォーカスを置く",
    async ({ moves, expected }) => {
      const withCall = row("test", "テスト", 30 * minute, {
        calls: [{ ...review.calls[0]!, seq: 8 }],
      });
      let stored: StatsPlace | null = null;
      const place = {
        remembered: () => stored,
        remember: (value: StatsPlace) => {
          stored = value;
        },
      };
      const first = await open(async () => response([review, withCall]), "/stats", { place });
      await screen.findByText("「レビュー」の内訳");
      keys(...moves);
      await screen.findByText("「テスト」の内訳");
      act(() => {
        first.controller.pushJump("tree", 0);
        void first.controller.navigate("/conversations/c9");
      });
      first.shown.unmount();
      await first.controller.jumpBack();
      const back = await first.screens.load(undefined);
      await act(async () => {
        render(<Layout controller={first.controller} main={back.content} />);
      });
      await screen.findByText("「テスト」の内訳");
      await waitFor(() =>
        expect({
          selected: selectedRow(),
          row: focused().getAttribute("data-stats-row"),
          side: focused().getAttribute("data-stats-side"),
        }).toEqual({ selected: "test", ...expected }),
      );
    },
  );

  it("統計で j で行を選んだまま、ツリーで会話を開き Ctrl+o で戻ることを 2 回くり返すと、最後に選んだ行が選ばれる", async () => {
    let stored: StatsPlace | null = null;
    const place = {
      remembered: () => stored,
      remember: (value: StatsPlace) => {
        stored = value;
      },
    };
    const first = await open(async () => response([review, test]), "/stats", { place });
    await screen.findByText("「レビュー」の内訳");
    keys("j");
    await screen.findByText("「テスト」の内訳");
    for (let trip = 0; trip < 2; trip++) {
      act(() => {
        first.controller.pushJump("tree", 0);
        void first.controller.navigate("/conversations/c9");
      });
      cleanup();
      await first.controller.jumpBack();
      const back = await first.screens.load(undefined);
      await act(async () => {
        render(<Layout controller={first.controller} main={back.content} />);
      });
      await screen.findByText(/^「.+」の内訳$/);
    }
    await waitFor(() => expect(selectedRow()).toBe("test"));
  });

  it("前に覚えた行があっても、統計を新しく開いて行を選ばずにツリーで会話を開き Ctrl+o で戻ると、開いたときの最初の行が選ばれる", async () => {
    let stored: StatsPlace | null = { rowKey: "test", area: "side", side: 0 };
    const place = {
      remembered: () => stored,
      remember: (value: StatsPlace) => {
        stored = value;
      },
    };
    const first = await open(async () => response([review, test]), "/stats", {
      place,
      before: (controller) => void controller.navigate("/stats"),
    });
    await screen.findByText("「レビュー」の内訳");
    act(() => {
      first.controller.pushJump("tree", 0);
      void first.controller.navigate("/conversations/c9");
    });
    first.shown.unmount();
    await first.controller.jumpBack();
    const back = await first.screens.load(undefined);
    await act(async () => {
      render(<Layout controller={first.controller} main={back.content} />);
    });
    await screen.findByText(/^「.+」の内訳$/);
    await waitFor(() =>
      expect({
        selected: selectedRow(),
        focused: focused().getAttribute("data-stats-row"),
      }).toEqual({ selected: "review", focused: "review" }),
    );
  });

  it("履歴で戻ったとき、統計の応答が後から届いても、覚えた右の欄の行にフォーカスを置く", async () => {
    let answer: (data: StatsResponse) => void = () => {};
    await open(() => new Promise((resolve) => (answer = resolve)), "/stats", {
      place: {
        remembered: () => ({ rowKey: "review", area: "side", side: 0 }),
        remember: () => {},
      },
      before: (controller) => controller.changeScreen("/stats", undefined, true),
    });
    await act(async () => answer(response([review, test])));
    await screen.findByText("「レビュー」の内訳");
    await waitFor(() => expect(focused().getAttribute("data-stats-side")).toBe("0"));
  });

  it("覚えた右の欄の行が新しい結果に無ければ、フォーカスとキーの操作先を左の表に置く", async () => {
    await open(async () => response([review, test]), "/stats", {
      place: {
        remembered: () => ({ rowKey: "review", area: "side", side: 5 }),
        remember: () => {},
      },
      before: (controller) => controller.changeScreen("/stats", undefined, true),
    });
    await screen.findByText("「レビュー」の内訳");
    await waitFor(() => expect(focused().getAttribute("data-stats-row")).toBe("review"));
    keys("j");
    expect({ selected: selectedRow(), focused: focused().getAttribute("data-stats-row") }).toEqual({
      selected: "test",
      focused: "test",
    });
  });

  it("Ctrl+o で戻して覚えた行を選んだ後に、条件の欄をクリックしても、選んでいた行を選んだまま残す", async () => {
    await open(async () => response([review, test]), "/stats", {
      place: {
        remembered: () => ({ rowKey: "test", area: "table", side: 0 }),
        remember: () => {},
      },
      before: (controller) => controller.changeScreen("/stats", undefined, true),
    });
    await screen.findByText("「テスト」の内訳");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "直近 7 日 ▾" }));
    });
    expect(selectedRow()).toBe("test");
  });

  it.each([
    { name: "期間の欄の今の値の選択肢", field: "1", option: "1" },
    { name: "ワークスペースの欄の選択肢", field: "2", option: "0" },
  ])(
    "Ctrl+o で戻した統計の応答が届く前に条件の欄を開き、届いた後に $name をクリックしても、覚えた行を選んだまま残す",
    async ({ field, option }) => {
      let answer: (data: StatsResponse) => void = () => {};
      await open(() => new Promise((resolve) => (answer = resolve)), "/stats", {
        place: {
          remembered: () => ({ rowKey: "test", area: "table", side: 0 }),
          remember: () => {},
        },
        before: (controller) => controller.changeScreen("/stats", undefined, true),
      });
      act(() => {
        fireEvent.click(document.querySelector(`[data-stats-field="${field}"]`)!);
      });
      await act(async () => answer(response([review, test])));
      await screen.findByText("「テスト」の内訳");
      act(() => {
        fireEvent.click(document.querySelector(`[data-stats-option="${option}"]`)!);
      });
      expect(selectedRow()).toBe("test");
    },
  );

  it("Ctrl+d で送ってカーソルの行が見えている範囲から外れると、送る前にカーソルの行へ戻さずに、見えている行へカーソルを移し、右の欄もその行に替える", async () => {
    const boxes: Record<string, { top: number; bottom: number }> = {
      "0": { top: -50, bottom: -16 },
      "1": { top: 10, bottom: 44 },
    };
    const measure = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        const box = boxes[this.getAttribute("data-stats-row-index") ?? ""] ?? {
          top: 0,
          bottom: 100,
        };
        return { ...box, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => box };
      });
    await open(async () => response([review, test]));
    await screen.findByText("「レビュー」の内訳");
    const revealed: (string | null)[] = [];
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value(this: Element) {
        revealed.push(this.getAttribute("data-stats-row"));
      },
    });
    keys("<C-d>");
    measure.mockRestore();
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    expect({
      selected: selectedRow(),
      focused: focused().getAttribute("data-stats-row"),
      revealed,
    }).toEqual({ selected: "test", focused: "test", revealed: ["test"] });
    await screen.findByText("「テスト」の内訳");
  });

  it("ほかの画面へ移った後に履歴で戻ると、URL の条件で求め直す", async () => {
    const view = await open(async () => response([review]), "/stats?group=agent&days=1");
    await screen.findByText("「レビュー」の内訳");
    view.shown.unmount();
    await act(async () => {
      render(<Layout controller={view.controller} main={view.screenContent.content} />);
    });
    await screen.findByText("「レビュー」の内訳");
    expect(view.api.stats.mock.calls).toEqual([
      [{ group: "agent", days: 1, workspaces: null, project: null }],
      [{ group: "agent", days: 1, workspaces: null, project: null }],
    ]);
  });

  it("Space に続けて h を押すと、この画面の h (左の表へ移る) ではなくキーの割り当ての続きとして働き、一覧を開く", async () => {
    const view = await open(async () => response([review]), "/stats", { before: registerHome });
    await screen.findByText("「レビュー」の内訳");
    keys("l");
    expect(focused().getAttribute("data-stats-side")).toBe("0");
    keys("<Space>");
    expect({
      prefix: view.controller.snapshot().prefix,
      candidate: screen.getByLabelText("続けて押せるキー").textContent?.includes("h 一覧"),
    }).toEqual({ prefix: "<Space>", candidate: true });
    keys("h");
    expect({
      opened: view.navigate.mock.calls,
      prefix: view.controller.snapshot().prefix,
      side: focused().getAttribute("data-stats-side"),
      row: focused().getAttribute("data-stats-row"),
    }).toEqual({ opened: [["/"]], prefix: "", side: "0", row: null });
  });

  it.each([
    { name: "キー列の候補に無いキー", key: "G", prepare: [] as string[], focus: { row: "review" } },
    { name: "Esc", key: "<Esc>", prepare: ["K"], focus: { field: "0" } },
  ])(
    "Space のあとに $name を押すと、何もせずに候補を閉じ、この画面のキーも働かない",
    async ({ key, prepare, focus }) => {
      const view = await open(async () => response([review, test, read]));
      await screen.findByText("「レビュー」の内訳");
      keys(...prepare);
      keys("<Space>");
      expect(screen.getByLabelText("続けて押せるキー")).toBeTruthy();
      keys(key);
      expect({
        selected: selectedRow(),
        focused: {
          row: focused().getAttribute("data-stats-row"),
          field: focused().getAttribute("data-stats-field"),
        },
        prefix: view.controller.snapshot().prefix,
        candidates: screen.queryByLabelText("続けて押せるキー"),
      }).toEqual({
        selected: "review",
        focused: { row: null, field: null, ...focus },
        prefix: "",
        candidates: null,
      });
    },
  );

  it("Ctrl+w に続けて h を押すと、この画面の h (左の表へ移る) ではなくキーの割り当ての続きとして働く", async () => {
    const view = await open(async () => response([review]));
    await screen.findByText("「レビュー」の内訳");
    keys("l");
    expect(focused().getAttribute("data-stats-side")).toBe("0");
    const move = vi.spyOn(view.controller, "move");
    keys("<C-w>");
    expect(view.controller.snapshot().prefix).toBe("<C-w>");
    keys("h");
    const result = {
      moved: [...move.mock.calls],
      prefix: view.controller.snapshot().prefix,
      side: focused().getAttribute("data-stats-side"),
      row: focused().getAttribute("data-stats-row"),
    };
    move.mockRestore();
    expect(result).toEqual({ moved: [[-1]], prefix: "", side: "0", row: null });
  });

  it.each([
    { name: "割り当ての無いキー", key: "G", prepare: [] as string[], focus: { row: "review" } },
    { name: "Esc", key: "<Esc>", prepare: ["K"], focus: { field: "0" } },
  ])(
    "Ctrl+w に続く $name を押すと、何もせずに続きを待つのをやめる",
    async ({ key, prepare, focus }) => {
      const view = await open(async () => response([review, test, read]));
      await screen.findByText("「レビュー」の内訳");
      keys(...prepare);
      keys("<C-w>");
      expect(view.controller.snapshot().prefix).toBe("<C-w>");
      keys(key);
      expect({
        selected: selectedRow(),
        focused: {
          row: focused().getAttribute("data-stats-row"),
          field: focused().getAttribute("data-stats-field"),
        },
        prefix: view.controller.snapshot().prefix,
      }).toEqual({
        selected: "review",
        focused: { row: null, field: null, ...focus },
        prefix: "",
      });
    },
  );

  it.each([
    { name: "図の列", target: '[data-stats-column="test"]', selected: "test", menu: false },
    { name: "行", target: '[data-stats-row="test"]', selected: "test", menu: false },
    { name: "条件の欄", target: '[data-stats-field="1"]', selected: "review", menu: true },
  ])(
    "Space のあとにマウスで $name を押すと、待っているキー列と候補を捨てる",
    async ({ target, selected, menu }) => {
      const view = await open(async () => response([review, test, read]));
      await screen.findByText("「レビュー」の内訳");
      keys("<Space>");
      expect(screen.getByLabelText("続けて押せるキー")).toBeTruthy();
      act(() => {
        fireEvent.click(document.querySelector(target)!);
      });
      expect({
        prefix: view.controller.snapshot().prefix,
        choices: view.controller.snapshot().prefixChoices.length,
        candidates: screen.queryByLabelText("続けて押せるキー"),
        selected: selectedRow(),
        menu: screen.queryByRole("menu") !== null,
      }).toEqual({ prefix: "", choices: 0, candidates: null, selected, menu });
    },
  );

  it("Space のあとにマウスで今すぐ集計のボタンを押すと、待っているキー列と候補を捨てて集計する", async () => {
    const view = await open(async () => response([review]));
    await screen.findByText("「レビュー」の内訳");
    keys("<Space>");
    expect(screen.getByLabelText("続けて押せるキー")).toBeTruthy();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "今すぐ集計" }));
    });
    expect({
      prefix: view.controller.snapshot().prefix,
      candidates: screen.queryByLabelText("続けて押せるキー"),
    }).toEqual({ prefix: "", candidates: null });
    await waitFor(() => expect(view.api.aggregate).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(view.api.stats).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("読み込んでいます…")).toBeNull());
  });

  it("Space のあとにマウスで選択肢を押すと、待っているキー列と候補を捨てる", async () => {
    const view = await open(async () => response([review]));
    await screen.findByText("「レビュー」の内訳");
    keys("K", "l", "<CR>");
    const options = screen.getAllByRole("menuitemradio");
    act(() => {
      view.controller.update({ prefix: "<Space>" });
    });
    act(() => {
      fireEvent.click(options[3]!);
    });
    await waitFor(() => expect(view.api.stats).toHaveBeenCalledTimes(2));
    expect(view.controller.snapshot().prefix).toBe("");
  });

  it("条件の行の選択肢を開いているあいだは Space と Ctrl+w は候補を出さず、選択肢のキーを先に扱う", async () => {
    const view = await open(async () => response([review]));
    await screen.findByText("「レビュー」の内訳");
    keys("K", "l", "<CR>");
    keys("<Space>", "<C-w>");
    expect({
      prefix: view.controller.snapshot().prefix,
      candidates: screen.queryByLabelText("続けて押せるキー"),
      options: screen.getAllByRole("menuitemradio").length,
    }).toEqual({ prefix: "", candidates: null, options: 4 });
  });

  it.each([
    { group: "category" as const, heading: "時間の長いタスク" },
    { group: "agent" as const, heading: "時間の長い回" },
  ])(
    "分類か種類を選ぶと、右の欄には$heading の一覧が時間の長い呼び出しの一覧より上に出る",
    async ({ group, heading }) => {
      const view = await open(async () => response([mixedRow("レビュー")], { group }));
      await screen.findByText(group === "agent" ? "「レビュー」の中" : "「レビュー」の内訳");
      const headings = [...document.querySelectorAll("h3")].map((node) => node.textContent);
      const sides = [...document.querySelectorAll("[data-stats-side]")].map((node) => ({
        index: node.getAttribute("data-stats-side"),
        task: node.textContent?.includes("在庫の一覧を作る") ?? false,
      }));
      keys("l");
      const first = focused().getAttribute("data-stats-side");
      keys("j");
      const second = focused().getAttribute("data-stats-side");
      keys("<CR>");
      expect({
        headings,
        sides,
        focus: [first, second],
        opened: view.navigate.mock.calls,
      }).toEqual({
        headings: [heading, "時間の長い呼び出し"],
        sides: [
          { index: "0", task: true },
          { index: "1", task: false },
        ],
        focus: ["0", "1"],
        opened: [["/conversations/c1?seq=6"]],
      });
    },
  );
});

it("統計の条件を変えたあと別の分割へ移って戻っても、分割に保存した URL のクエリが保たれる", async () => {
  const view = await open(async () => response([review]));
  await screen.findByText("「レビュー」の内訳");
  keys("K", "l", "<C-a>");
  await waitFor(() => expect(view.api.stats).toHaveBeenCalledTimes(2));
  const first = view.controller.splitWindows.focused;
  await act(async () => {
    await view.controller.openInNewSplit("horizontal", "/conversations/c1", "none");
  });
  const second = view.controller.splitWindows.focused;
  act(() => {
    view.controller.focusSplit(first);
  });
  const moved = {
    url: view.controller.options.url,
    saved: view.controller.splitWindows.state(first)?.url,
  };
  act(() => {
    view.controller.focusSplit(second);
  });
  act(() => {
    view.controller.closeSplitWindow();
  });
  const closed = view.controller.options.url;
  const reloaded = new BufferController({
    url: "/stats?group=category&days=30",
    positions: view.controller.positions,
  });
  expect({
    moved,
    closed,
    reloaded: reloaded.options.url,
    reloadedSaved: reloaded.splitWindows.state(first)?.url,
  }).toEqual({
    moved: { url: "/stats?group=category&days=30", saved: "/stats?group=category&days=30" },
    closed: "/stats?group=category&days=30",
    reloaded: "/stats?group=category&days=30",
    reloadedSaved: "/stats?group=category&days=30",
  });
});

it("背景の分割ウィンドウの統計は、行を選ぶとその分割ウィンドウへフォーカスが移り、背景の store 更新ではフォーカスを奪わない", async () => {
  let answer: ((data: StatsResponse) => void) | undefined;
  const api = {
    stats: vi.fn(() => new Promise<StatsResponse>((resolve) => (answer = resolve))),
    aggregate: vi.fn<StatsApi["aggregate"]>(async () => {}),
    workspaces: vi.fn<StatsApi["workspaces"]>(async () => [
      { id: w1, name: "仕事", projects: [{ id: "p1", name: "在庫" }] },
    ]),
  };
  const controller = new BufferController({ url: "/conversations/c1" });
  const screens = createStatsScreens({
    controller,
    api,
    place: { remembered: () => null, remember: () => {} },
  });
  await controller.openInNewSplit("horizontal", "/stats", "none");
  const statsScreen = await screens.load(undefined);
  controller.focusSplit("w1");
  const rendered = render(
    <Layout
      controller={controller}
      main={null}
      renderSplit={(id) => (id === "w2" ? statsScreen.content : <div data-other="">別の画面</div>)}
    />,
  );
  try {
    await act(async () => {
      answer?.(response([review]));
    });
    await screen.findByText("「レビュー」の内訳");
    const background = {
      focused: controller.snapshot().splitId,
      active: document.activeElement,
    };
    const row = document.querySelector<HTMLButtonElement>('[data-stats-row="review"]')!;
    act(() => row.focus());
    await waitFor(() => expect(controller.snapshot().splitId).toBe("w2"));
    expect({
      background,
      moved: { split: controller.snapshot().splitId, active: controller.snapshot().active },
    }).toEqual({
      background: { focused: "w1", active: document.body },
      moved: { split: "w2", active: "main" },
    });
  } finally {
    rendered.unmount();
  }
});

it("リサイズモードのあいだは、Ctrl+r のあと j / k で高さを変え、r で読み直さず、Esc で終わる", async () => {
  const view = await open(async () => response([review]), "/stats", {
    before: (controller) => {
      void controller.openInNewSplit("vertical", "/stats-other", "none");
    },
  });
  await screen.findByText("「レビュー」の内訳");
  const id = view.controller.snapshot().splitId;
  const height = () => {
    const rect = layoutRects(view.controller.snapshot().layout).get(id)!;
    return rect.bottom - rect.top;
  };
  const target = document.querySelector<HTMLElement>("[data-stats-table]")!;
  const statsCalls = view.api.stats.mock.calls.length;
  act(() => press(target, "<C-r>"));
  const entered = view.controller.snapshot().resize;
  act(() => press(target, "j"));
  const taller = height();
  act(() => press(target, "k"));
  const shorter = height();
  act(() => press(target, "r"));
  const callsAfterR = view.api.stats.mock.calls.length;
  act(() => press(target, "<Esc>"));
  expect({
    entered,
    taller,
    shorter,
    statsCalls,
    callsAfterR,
    afterEsc: view.controller.snapshot().resize,
  }).toEqual({
    entered: "split",
    taller: 0.55,
    shorter: 0.5,
    statsCalls,
    callsAfterR: statsCalls,
    afterEsc: null,
  });
});

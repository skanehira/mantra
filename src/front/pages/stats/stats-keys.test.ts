import { describe, expect, it } from "vite-plus/test";
import {
  initialStatsKeys,
  statsKey,
  visibleRow,
  type StatsKeyContext,
  type StatsKeyEffect,
  type StatsKeyState,
} from "./stats-keys";

const context: StatsKeyContext = {
  rows: 3,
  sides: 2,
  fields: [
    { options: ["category", "agent"], current: 0 },
    { options: ["1", "7", "30", "90"], current: 1 },
    { options: ["w1", "w2"], current: 0, picked: ["w1", "w2"] },
    { options: ["", "p1"], current: 0 },
    { options: ["", "chat"], current: 0 },
  ],
};
function press(start: Partial<StatsKeyState>, keys: string[], fields = context.fields) {
  let state: StatsKeyState = { ...initialStatsKeys, ...start };
  const effects: StatsKeyEffect[] = [];
  let handled = true;
  for (const key of keys) {
    const result = statsKey(state, key, { ...context, fields });
    state = result.state;
    effects.push(...result.effects);
    handled = result.handled;
  }
  return {
    area: state.area,
    row: state.row,
    side: state.side,
    menu: state.menu !== null,
    effects,
    handled,
  };
}
const at = (area: StatsKeyState["area"], extra: Partial<ReturnType<typeof press>> = {}) => ({
  area,
  row: 0,
  side: 0,
  menu: false,
  effects: [],
  handled: true,
  ...extra,
});

describe("統計の画面のキー", () => {
  it.each([
    {
      name: "選択肢を開いて番号と Enter を押すと、その番号の値に替える",
      start: { area: "conditions" as const, field: 1 },
      keys: ["<CR>", "3", "<CR>"],
      expected: at("conditions", { effects: [{ type: "condition", field: 1, value: "30" }] }),
    },
    {
      name: "ワークスペースの選択肢で外してから Esc を押すと、求め直さずに閉じる",
      start: { area: "conditions" as const, field: 2 },
      keys: ["<CR>", "<Space>", "<Esc>"],
      expected: at("conditions"),
    },
    {
      name: "ワークスペースの欄では Ctrl+a が働かない",
      start: { area: "conditions" as const, field: 2 },
      keys: ["<C-a>"],
      expected: at("conditions", { handled: false }),
    },
    {
      name: "最初の値で Ctrl+x を押しても替えない",
      start: { area: "conditions" as const, field: 0 },
      keys: ["<C-x>"],
      expected: at("conditions"),
    },
    {
      name: "Tab で条件の行・左の表・右の欄の順に巡る",
      start: { area: "table" as const },
      keys: ["<Tab>", "<Tab>"],
      expected: at("conditions"),
    },
    {
      name: "Shift+Tab で逆の順に巡る",
      start: { area: "table" as const },
      keys: ["<S-Tab>"],
      expected: at("conditions"),
    },
    {
      name: "左の表の端では j / k で止まる",
      start: { area: "table" as const },
      keys: ["k", "j", "j", "j", "j"],
      expected: at("table", { row: 2 }),
    },
    {
      name: "gg と G で最初と最後の行へ移る",
      start: { area: "table" as const, row: 1 },
      keys: ["G", "g", "g"],
      expected: at("table", { row: 0 }),
    },
    {
      name: "右の欄から h で戻り、l で前に選んでいた右の欄の行へ戻る",
      start: { area: "side" as const, side: 1 },
      keys: ["h", "l"],
      expected: at("side", { side: 1 }),
    },
  ])("$name", ({ start, keys, expected }) => {
    expect(press(start, keys)).toEqual(expected);
  });

  it("R を押すと集計の要求を返し、r を押すと読み直しの要求を返す", () => {
    expect({
      aggregate: press({ area: "table" }, ["R"]),
      reload: press({ area: "table" }, ["r"]),
    }).toEqual({
      aggregate: at("table", { effects: [{ type: "aggregate" }] }),
      reload: at("table", { effects: [{ type: "reload" }] }),
    });
  });

  it("ワークスペースの一覧を読めず選択肢が無いとき、ワークスペースの欄の選択肢で Space と Enter を押しても何も選ばずに閉じ、求め直さない", () => {
    const fields = context.fields.with(2, { options: [], current: 0, picked: [] });
    expect(press({ area: "conditions", field: 2 }, ["<CR>", "<Space>", "<CR>"], fields)).toEqual(
      at("conditions"),
    );
  });
});

describe("半画面送った後のカーソル", () => {
  const rows = [0, 30, 60, 90, 120].map((top) => ({ top, bottom: top + 30 }));
  it.each([
    {
      name: "カーソルの行が見えていれば、そのまま残す",
      current: 2,
      view: { top: 30, bottom: 120 },
      row: 2,
    },
    {
      name: "カーソルの行が上へ外れたら、見えている最初の行へ移す",
      current: 0,
      view: { top: 50, bottom: 140 },
      row: 2,
    },
    {
      name: "カーソルの行が下へ外れたら、見えている最後の行へ移す",
      current: 4,
      view: { top: 0, bottom: 100 },
      row: 2,
    },
    {
      name: "見えている行が 1 つも無ければ、カーソルを移さない",
      current: 0,
      view: { top: 200, bottom: 290 },
      row: 0,
    },
  ])("$name", ({ current, view, row }) => {
    expect(visibleRow(current, rows, view)).toBe(row);
  });
});

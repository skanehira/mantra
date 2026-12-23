import { describe, expect, it } from "vite-plus/test";
import { decideProjectDrop, type DragRect, type ProjectBlockGeometry } from "./tree-drag";

const order = ["a", "b", "c", "d"];
const blocks: ProjectBlockGeometry[] = [
  { id: "a", top: 20, height: 40 },
  { id: "b", top: 70, height: 120 },
  { id: "c", top: 200, height: 30 },
  { id: "d", top: 240, height: 30 },
];
const list: DragRect = { left: 0, top: 10, right: 240, bottom: 290 };

describe("プロジェクトのドロップ位置", () => {
  it("プロジェクトの一覧の矩形の外で離すと元の順のままにする", () => {
    for (const pointer of [
      { x: -1, y: 100 },
      { x: 241, y: 100 },
      { x: 100, y: 9 },
      { x: 100, y: 291 },
    ]) {
      expect(decideProjectDrop({ order, dragged: "c", blocks, list, pointer })).toEqual({
        kind: "outside",
      });
    }
  });

  it("プロジェクトの塊の中央より上で離すとそのプロジェクトの前に、下で離すと後ろに挿入する", () => {
    const expanded = blocks[1]!;
    expect(
      decideProjectDrop({
        order,
        dragged: "d",
        blocks,
        list,
        pointer: { x: 100, y: expanded.top + expanded.height / 4 },
      }),
    ).toEqual({ kind: "move", gap: 1, order: ["a", "d", "b", "c"] });
    expect(
      decideProjectDrop({
        order,
        dragged: "a",
        blocks,
        list,
        pointer: { x: 100, y: expanded.top + (expanded.height * 3) / 4 },
      }),
    ).toEqual({ kind: "move", gap: 2, order: ["b", "a", "c", "d"] });
  });

  it("塊の隙間や一覧の下の余白は直前のプロジェクトの後ろとみなし、先頭の上は先頭の前とみなす", () => {
    expect(
      decideProjectDrop({ order, dragged: "d", blocks, list, pointer: { x: 100, y: 65 } }),
    ).toEqual({ kind: "move", gap: 1, order: ["a", "d", "b", "c"] });
    expect(
      decideProjectDrop({ order, dragged: "a", blocks, list, pointer: { x: 100, y: 280 } }),
    ).toEqual({ kind: "move", gap: 4, order: ["b", "c", "d", "a"] });
    expect(
      decideProjectDrop({ order, dragged: "d", blocks, list, pointer: { x: 100, y: 15 } }),
    ).toEqual({ kind: "move", gap: 0, order: ["d", "a", "b", "c"] });
  });

  it("元の位置と同じなら何もしない", () => {
    expect(
      decideProjectDrop({ order, dragged: "c", blocks, list, pointer: { x: 100, y: 210 } }),
    ).toEqual({ kind: "same", gap: 2 });
    expect(
      decideProjectDrop({ order, dragged: "c", blocks, list, pointer: { x: 100, y: 225 } }),
    ).toEqual({ kind: "same", gap: 3 });
  });

  it("1 件しか無ければどの位置に離しても元の順のままにする", () => {
    expect(
      decideProjectDrop({
        order: ["a"],
        dragged: "a",
        blocks: [blocks[0]!],
        list,
        pointer: { x: 100, y: 280 },
      }),
    ).toEqual({ kind: "same", gap: 1 });
  });
});

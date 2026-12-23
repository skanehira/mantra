import { describe, expect, it } from "vite-plus/test";
import { decideColumnDrop, type ColumnGeometry, type DragRect } from "./board-drag";

const order = ["urgent", "reply", "design", "implement", "merge", "pr", "pending", "done"];
const columns: ColumnGeometry[] = order.map((name, index) => ({
  name,
  left: index * 190,
  width: 180,
  top: 10,
  height: 400,
}));
const board: DragRect = { left: 0, top: 0, right: 1520, bottom: 600 };

describe("カラムのドロップ位置", () => {
  it("ボードの矩形の外で離すと元の順のままにする", () => {
    for (const pointer of [
      { x: -1, y: 200 },
      { x: 1521, y: 200 },
      { x: 300, y: -1 },
      { x: 300, y: 601 },
    ]) {
      expect(decideColumnDrop({ order, dragged: "design", columns, board, pointer })).toEqual({
        kind: "outside",
      });
    }
  });

  it("カラムの見出しの列の中央より左で離すとそのカラムの前に、右で離すと後ろに挿入する", () => {
    const design = columns[2]!;
    const reply = columns[1]!;
    const implement = columns[3]!;
    expect(
      decideColumnDrop({
        order,
        dragged: "design",
        columns,
        board,
        pointer: { x: reply.left + reply.width / 4, y: 100 },
      }),
    ).toEqual({
      kind: "move",
      gap: 1,
      order: ["urgent", "design", "reply", "implement", "merge", "pr", "pending", "done"],
    });
    expect(
      decideColumnDrop({
        order,
        dragged: "design",
        columns,
        board,
        pointer: { x: implement.left + (implement.width * 3) / 4, y: 100 },
      }),
    ).toEqual({
      kind: "move",
      gap: 4,
      order: ["urgent", "reply", "implement", "design", "merge", "pr", "pending", "done"],
    });
    expect(
      decideColumnDrop({
        order,
        dragged: "design",
        columns,
        board,
        pointer: { x: design.left + design.width / 4, y: 100 },
      }),
    ).toEqual({ kind: "same", gap: 2 });
  });

  it("要対応も左端から外せる", () => {
    const done = columns[7]!;
    expect(
      decideColumnDrop({
        order,
        dragged: "urgent",
        columns,
        board,
        pointer: { x: done.left + done.width / 4, y: 100 },
      }),
    ).toEqual({
      kind: "move",
      gap: 7,
      order: ["reply", "design", "implement", "merge", "pr", "pending", "urgent", "done"],
    });
  });

  it("カラムの下の余白でも、ボードの内側ならポインタの横位置で挿入位置を決める", () => {
    const reply = columns[1]!;
    expect(
      decideColumnDrop({
        order,
        dragged: "design",
        columns,
        board,
        pointer: { x: reply.left + reply.width / 4, y: 500 },
      }),
    ).toEqual({
      kind: "move",
      gap: 1,
      order: ["urgent", "design", "reply", "implement", "merge", "pr", "pending", "done"],
    });
  });

  it("最初のカラムより左でもボードの内側なら先頭の前に、最後のカラムより右なら末尾の後ろに挿入する", () => {
    expect(
      decideColumnDrop({
        order,
        dragged: "done",
        columns,
        board,
        pointer: { x: 5, y: 100 },
      }),
    ).toEqual({
      kind: "move",
      gap: 0,
      order: ["done", "urgent", "reply", "design", "implement", "merge", "pr", "pending"],
    });
    expect(
      decideColumnDrop({
        order,
        dragged: "urgent",
        columns,
        board,
        pointer: { x: 1500, y: 100 },
      }),
    ).toEqual({
      kind: "move",
      gap: 8,
      order: ["reply", "design", "implement", "merge", "pr", "pending", "done", "urgent"],
    });
  });
});

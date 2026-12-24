import { describe, expect, it } from "vite-plus/test";
import fc from "fast-check";
import {
  closeLeaf,
  layoutIds,
  layoutRects,
  neighborOf,
  restoreLayout,
  saveLayout,
  singleLayout,
  splitLeaf,
  type LayoutDirection,
  type LayoutNode,
  type SplitDirection,
} from "./window-layout";

const directionArb = fc.constantFrom<SplitDirection>("vertical", "horizontal");
const moveArb = fc.constantFrom<LayoutDirection>("left", "right", "up", "down");

function build(steps: fc.Arbitrary<{ target: number; direction: SplitDirection }>) {
  return fc.array(steps, { minLength: 0, maxLength: 12 }).map((plan) => {
    let tree: LayoutNode = singleLayout("w0");
    const known = ["w0"];
    let next = 1;
    for (const { target, direction } of plan) {
      const anchor = known[target % known.length];
      const id = `w${next++}`;
      tree = splitLeaf(tree, anchor, id, direction);
      known.push(id);
    }
    return tree;
  });
}

const stepArb = fc.record({
  target: fc.integer({ min: 0, max: 100 }),
  direction: directionArb,
});

const treeArb = build(stepArb);

function rectsWithin(tree: LayoutNode) {
  const rects = layoutRects(tree);
  for (const rect of rects.values()) {
    expect(rect.left).toBeGreaterThanOrEqual(0);
    expect(rect.top).toBeGreaterThanOrEqual(0);
    expect(rect.right).toBeLessThanOrEqual(1 + 1e-9);
    expect(rect.bottom).toBeLessThanOrEqual(1 + 1e-9);
    expect(rect.right).toBeGreaterThan(rect.left);
    expect(rect.bottom).toBeGreaterThan(rect.top);
  }
}

function rectsDisjoint(tree: LayoutNode) {
  const entries = [...layoutRects(tree).entries()];
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const [a, ra] = entries[i];
      const [b, rb] = entries[j];
      const overlapX = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const overlapY = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      expect(overlapX <= 1e-9 || overlapY <= 1e-9, `${a} と ${b} が重なる`).toBe(true);
    }
  }
}

describe("分割の木", () => {
  it("分割すると葉が 1 つ増え、元の葉と新しい葉が残る", () => {
    fc.assert(
      fc.property(treeArb, directionArb, (tree, direction) => {
        const before = layoutIds(tree);
        const id = "new-leaf";
        const next = splitLeaf(tree, before[0], id, direction);
        const after = layoutIds(next);
        expect(after.length).toBe(before.length + 1);
        expect(after).toContain(id);
        for (const old of before) expect(after).toContain(old);
        expect(new Set(after).size).toBe(after.length);
      }),
    );
  });

  it("垂直分割では新しい葉が元の葉の下、水平分割では左に置かれ、並び順の隣に来る", () => {
    fc.assert(
      fc.property(treeArb, directionArb, (tree, direction) => {
        const before = layoutIds(tree);
        const target = before[Math.floor(before.length / 2)];
        const next = splitLeaf(tree, target, "x", direction);
        const after = layoutIds(next);
        const index = after.indexOf(target);
        if (direction === "vertical") expect(after[index + 1]).toBe("x");
        else expect(after[index - 1]).toBe("x");
        const rects = layoutRects(next);
        const a = rects.get(target)!;
        const b = rects.get("x")!;
        if (direction === "vertical") {
          expect(b.top).toBeCloseTo(a.bottom, 9);
          expect(b.left).toBeCloseTo(a.left, 9);
        } else {
          expect(b.right).toBeCloseTo(a.left, 9);
          expect(b.top).toBeCloseTo(a.top, 9);
        }
      }),
    );
  });

  it("2 つ以上の葉があるとき閉じるとその葉だけが消え、残りの葉の並びは変わらない", () => {
    fc.assert(
      fc.property(
        treeArb.filter((tree) => layoutIds(tree).length > 1),
        fc.integer({ min: 0, max: 100 }),
        (tree, pick) => {
          const before = layoutIds(tree);
          const target = before[pick % before.length];
          const closed = closeLeaf(tree, target);
          expect(closed).not.toBeNull();
          const after = layoutIds(closed!);
          expect(after).toEqual(before.filter((id) => id !== target));
        },
      ),
    );
  });

  it("最後の 1 つの葉は閉じられない", () => {
    fc.assert(
      fc.property(
        treeArb.filter((tree) => layoutIds(tree).length > 1),
        (tree) => {
          let current: LayoutNode | null = tree;
          for (const id of layoutIds(tree)) {
            if (layoutIds(current!).length === 1) break;
            current = closeLeaf(current!, id);
          }
          expect(layoutIds(current!)).toHaveLength(1);
          expect(closeLeaf(current!, layoutIds(current!)[0])).toBeNull();
        },
      ),
    );
  });

  it("どの形でも葉の領域は重ならず、画面全体を覆い、画面の大きさに依らない", () => {
    fc.assert(
      fc.property(treeArb, (tree) => {
        rectsWithin(tree);
        rectsDisjoint(tree);
        const rects = [...layoutRects(tree).values()];
        const area = rects.reduce((sum, r) => sum + (r.right - r.left) * (r.bottom - r.top), 0);
        expect(area).toBeCloseTo(1, 9);
        const left = Math.min(...rects.map((r) => r.left));
        const top = Math.min(...rects.map((r) => r.top));
        const right = Math.max(...rects.map((r) => r.right));
        const bottom = Math.max(...rects.map((r) => r.bottom));
        expect({ left, top, right, bottom }).toEqual({ left: 0, top: 0, right: 1, bottom: 1 });
      }),
    );
  });

  it("隣の分割ウィンドウは自分ではなく、移る向きの側にある葉を返す", () => {
    fc.assert(
      fc.property(treeArb, fc.integer({ min: 0, max: 100 }), moveArb, (tree, pick, direction) => {
        const ids = layoutIds(tree);
        const id = ids[pick % ids.length];
        const next = neighborOf(tree, id, direction);
        if (next === null) return;
        expect(next).not.toBe(id);
        expect(ids).toContain(next);
        const rects = layoutRects(tree);
        const a = rects.get(id)!;
        const b = rects.get(next)!;
        if (direction === "left") {
          expect(b.right).toBeLessThanOrEqual(a.left + 1e-9);
          expect(Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)).toBeGreaterThan(0);
        } else if (direction === "right") {
          expect(b.left).toBeGreaterThanOrEqual(a.right - 1e-9);
          expect(Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)).toBeGreaterThan(0);
        } else if (direction === "up") {
          expect(b.bottom).toBeLessThanOrEqual(a.top + 1e-9);
          expect(Math.min(a.right, b.right) - Math.max(a.left, b.left)).toBeGreaterThan(0);
        } else {
          expect(b.top).toBeGreaterThanOrEqual(a.bottom - 1e-9);
          expect(Math.min(a.right, b.right) - Math.max(a.left, b.left)).toBeGreaterThan(0);
        }
      }),
    );
  });

  it("左右に並べたときは互いが左右の隣になり、上下に並べたときは互いが上下の隣になる", () => {
    fc.assert(
      fc.property(directionArb, (direction) => {
        const tree = splitLeaf(singleLayout("a"), "a", "b", direction);
        const forward = direction === "vertical" ? "down" : "left";
        const backward = direction === "vertical" ? "up" : "right";
        expect(neighborOf(tree, "a", forward)).toBe("b");
        expect(neighborOf(tree, "b", backward)).toBe("a");
        expect(neighborOf(tree, "a", backward)).toBeNull();
        expect(neighborOf(tree, "b", forward)).toBeNull();
      }),
    );
  });

  it("保存の形に直して戻すと同じ木になる", () => {
    fc.assert(
      fc.property(treeArb, (tree) => {
        expect(restoreLayout(saveLayout(tree))).toEqual(tree);
      }),
    );
  });

  it("形の壊れた保存は読み込まない", () => {
    expect(restoreLayout(null)).toBeNull();
    expect(restoreLayout({ kind: "leaf" })).toBeNull();
    expect(restoreLayout({ kind: "split", direction: "diagonal", children: [] })).toBeNull();
    expect(
      restoreLayout({
        kind: "split",
        direction: "vertical",
        children: [
          { kind: "leaf", id: "a" },
          { kind: "leaf", id: "a" },
        ],
      }),
    ).toBeNull();
  });
});

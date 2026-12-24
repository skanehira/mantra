import { describe, expect, it } from "vite-plus/test";
import fc from "fast-check";
import {
  closeLeaf,
  layoutIds,
  layoutRects,
  moveLeaf,
  neighborOf,
  resizeLeaf,
  restoreLayout,
  saveLayout,
  singleLayout,
  splitLeaf,
  type LayoutDirection,
  type LayoutNode,
  type MoveEdge,
  type ResizeKind,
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

  it("割合を持たない保存は 0.5 として読み、有限でない割合は 0.5、範囲外は近い端に収める", () => {
    const saved = (ratio?: unknown) => ({
      kind: "split",
      direction: "horizontal",
      ...(ratio === undefined ? {} : { ratio }),
      children: [
        { kind: "leaf", id: "a" },
        { kind: "leaf", id: "b" },
      ],
    });
    const ratioOf = (value: unknown) => {
      const restored = restoreLayout(value) as Extract<LayoutNode, { kind: "split" }>;
      return restored.ratio;
    };
    expect([
      ratioOf(saved()),
      ratioOf(saved(Number.NaN)),
      ratioOf(saved(Number.POSITIVE_INFINITY)),
      ratioOf(saved(-1)),
      ratioOf(saved(5)),
      ratioOf(saved(0.35)),
    ]).toEqual([0.5, 0.5, 0.5, 0.1, 0.9, 0.35]);
  });

  it("リサイズは向きが合う一番近い分割の割合を 0.05 ずつ変え、向きが無いか端では変えない", () => {
    const horizontal = splitLeaf(singleLayout("a"), "a", "b", "horizontal");
    const ratio = (node: LayoutNode) => (node.kind === "split" ? node.ratio : Number.NaN);
    const resized = (node: LayoutNode, id: string, kind: ResizeKind) => resizeLeaf(node, id, kind);
    expect([
      ratio(resized(horizontal, "a", "widen").node),
      ratio(resized(horizontal, "b", "widen").node),
      ratio(resized(horizontal, "a", "narrow").node),
      ratio(resized(horizontal, "b", "narrow").node),
    ]).toEqual([0.45, 0.55, 0.55, 0.45]);
    expect(resized(horizontal, "a", "taller")).toEqual({ node: horizontal, changed: false });
    expect(resized(horizontal, "a", "shorter")).toEqual({ node: horizontal, changed: false });
    const vertical = splitLeaf(singleLayout("a"), "a", "b", "vertical");
    expect(resized(vertical, "a", "widen")).toEqual({ node: vertical, changed: false });
    expect(resized(vertical, "a", "narrow")).toEqual({ node: vertical, changed: false });
    expect(ratio(resized(vertical, "b", "taller").node)).toBe(0.45);
    expect(ratio(resized(vertical, "b", "shorter").node)).toBe(0.55);
    const upper = {
      kind: "split" as const,
      direction: "horizontal" as const,
      ratio: 0.9,
      children: [singleLayout("a"), singleLayout("b")] as [LayoutNode, LayoutNode],
    };
    expect(resized(upper, "a", "widen")).toEqual({ node: upper, changed: false });
    const lower = { ...upper, ratio: 0.1 };
    expect(resized(lower, "b", "widen")).toEqual({ node: lower, changed: false });
    expect(resized({ ...upper, ratio: 0.85 }, "a", "widen")).toMatchObject({
      changed: true,
      node: { ratio: 0.9 },
    });
  });

  it("入れ子の分割ではフォーカス中の分割に一番近い向きの節を変える", () => {
    const tree = splitLeaf(
      splitLeaf(singleLayout("a"), "a", "b", "horizontal"),
      "b",
      "c",
      "vertical",
    );
    const top = resizeLeaf(tree, "c", "taller");
    expect(top.changed).toBe(true);
    const rects = layoutRects(top.node);
    expect(rects.get("c")!.bottom - rects.get("c")!.top).toBeCloseTo(0.55, 9);
    const wide = resizeLeaf(tree, "c", "widen");
    expect(wide.changed).toBe(true);
    expect(layoutRects(wide.node).get("c")!.right).toBeCloseTo(0.55, 9);
  });

  it("リサイズを繰り返しても割合は 0.1 から 0.9 の間に収まり、端に達すると変わらなくなる", () => {
    const kindArb = fc.constantFrom<ResizeKind>("narrow", "widen", "shorter", "taller");
    fc.assert(
      fc.property(treeArb, fc.integer({ min: 0, max: 100 }), kindArb, (tree, pick, kind) => {
        const ids = layoutIds(tree);
        const id = ids[pick % ids.length];
        let current = tree;
        for (let step = 0; step < 30; step += 1) {
          const next = resizeLeaf(current, id, kind);
          for (const ratio of ratios(current)) {
            expect(ratio).toBeGreaterThanOrEqual(0.1 - 1e-9);
            expect(ratio).toBeLessThanOrEqual(0.9 + 1e-9);
          }
          if (next.changed) {
            const before = ratios(current);
            const after = ratios(next.node);
            const changed = before.flatMap((ratio, index) =>
              Math.abs(ratio - after[index]) > 1e-9 ? [{ before: ratio, after: after[index] }] : [],
            );
            expect(changed).toHaveLength(1);
            expect(Math.abs(changed[0].after - changed[0].before)).toBeCloseTo(0.05, 9);
          } else {
            expect(next.node).toBe(current);
            break;
          }
          current = next.node;
        }
        expect(resizeLeaf(current, id, kind).changed).toBe(false);
      }),
    );
  });

  it("保存と復元は割合を保つ", () => {
    const resized = resizeLeaf(
      splitLeaf(singleLayout("a"), "a", "b", "horizontal"),
      "a",
      "widen",
    ).node;
    expect(restoreLayout(saveLayout(resized))).toEqual(resized);
  });

  it("移動すると、同じ向きの行 (列) が 10 個以下なら等分し、向きが違うか残りが 1 つなら半分ずつにする", () => {
    const edgeArb = fc.constantFrom<MoveEdge>("left", "right", "up", "down");
    fc.assert(
      fc.property(
        treeArb.filter((tree) => layoutIds(tree).length > 1),
        fc.integer({ min: 0, max: 100 }),
        edgeArb,
        (tree, pick, edge) => {
          const ids = layoutIds(tree);
          const id = ids[pick % ids.length];
          const remaining = closeLeaf(tree, id)!;
          const direction: SplitDirection =
            edge === "left" || edge === "right" ? "horizontal" : "vertical";
          const next = moveLeaf(tree, id, edge);
          expect(layoutIds(next).slice().sort()).toEqual(ids.slice().sort());
          for (const ratio of ratios(next)) {
            expect(ratio).toBeGreaterThanOrEqual(0.1 - 1e-9);
            expect(ratio).toBeLessThanOrEqual(0.9 + 1e-9);
          }
          const flattened =
            remaining.kind === "split" && remaining.direction === direction
              ? flattenSame(remaining, direction)
              : null;
          if (flattened && flattened.length + 1 <= 10) {
            const ordered =
              edge === "left" || edge === "up"
                ? [{ kind: "leaf" as const, id }, ...flattened]
                : [...flattened, { kind: "leaf" as const, id }];
            const flattenedNext = flattenSame(next, direction);
            expect(flattenedNext.map((node) => layoutIds(node))).toEqual(
              ordered.map((node) => layoutIds(node)),
            );
            const rects = layoutRects(next);
            for (const child of flattenedNext) {
              const boxes = layoutIds(child).map((leaf) => rects.get(leaf)!);
              const size =
                direction === "horizontal"
                  ? Math.max(...boxes.map((box) => box.right)) -
                    Math.min(...boxes.map((box) => box.left))
                  : Math.max(...boxes.map((box) => box.bottom)) -
                    Math.min(...boxes.map((box) => box.top));
              expect(size).toBeCloseTo(1 / ordered.length, 9);
            }
          } else {
            expect(next.kind).toBe("split");
            if (next.kind !== "split") return;
            expect(next.direction).toBe(direction);
            expect(next.ratio).toBe(0.5);
            const first = edge === "left" || edge === "up";
            expect(next.children[first ? 0 : 1]).toEqual({ kind: "leaf", id });
            expect(next.children[first ? 1 : 0]).toEqual(remaining);
          }
        },
      ),
    );
  });

  it("移動する分割ウィンドウを足すと同じ行 (列) の子が 10 個なら 0.1 ずつに等分し、11 個なら半分ずつにする", () => {
    const build = (count: number) => {
      let tree: LayoutNode = singleLayout("w0");
      for (let index = 1; index < count; index += 1) {
        tree = splitLeaf(tree, `w${index - 1}`, `w${index}`, "horizontal");
      }
      return tree;
    };
    const ten = build(10);
    const movedTen = moveLeaf(ten, "w0", "right");
    const rectsTen = layoutRects(movedTen);
    for (const id of layoutIds(ten)) {
      expect(rectsTen.get(id)!.right - rectsTen.get(id)!.left).toBeCloseTo(0.1, 9);
    }
    const eleven = build(11);
    const movedEleven = moveLeaf(eleven, "w0", "right");
    const rectsEleven = layoutRects(movedEleven);
    expect(rectsEleven.get("w0")!.left).toBeCloseTo(0.5, 9);
    expect(rectsEleven.get("w0")!.right).toBeCloseTo(1, 9);
    const rest = layoutRects(closeLeaf(eleven, "w0")!);
    expect(rectsEleven.get("w1")!.right - rectsEleven.get("w1")!.left).toBeCloseTo(
      (rest.get("w1")!.right - rest.get("w1")!.left) * 0.5,
      9,
    );
  });
});

function ratios(node: LayoutNode): number[] {
  if (node.kind === "leaf") return [];
  return [...ratios(node.children[0]), ...ratios(node.children[1]), node.ratio];
}

function flattenSame(node: LayoutNode, direction: SplitDirection): LayoutNode[] {
  if (node.kind === "leaf") return [node];
  if (node.direction !== direction) return [node];
  return [...flattenSame(node.children[0], direction), ...flattenSame(node.children[1], direction)];
}

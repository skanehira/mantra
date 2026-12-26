export type SplitDirection = "vertical" | "horizontal";
export type LayoutDirection = "left" | "right" | "up" | "down";
export type ResizeKind = "narrow" | "widen" | "shorter" | "taller";
export type MoveEdge = "left" | "right" | "up" | "down";
export type LayoutLeaf = { kind: "leaf"; id: string };
export type LayoutSplit = {
  kind: "split";
  direction: SplitDirection;
  ratio: number;
  children: [LayoutNode, LayoutNode];
};
export type LayoutNode = LayoutLeaf | LayoutSplit;
export type Rect = { left: number; top: number; right: number; bottom: number };

export const RATIO_MIN = 0.1;
export const RATIO_MAX = 0.9;
export const RATIO_STEP = 0.05;

export function singleLayout(id: string): LayoutLeaf {
  return { kind: "leaf", id };
}

export function layoutIds(node: LayoutNode): string[] {
  if (node.kind === "leaf") return [node.id];
  return [...layoutIds(node.children[0]), ...layoutIds(node.children[1])];
}

export function splitLeaf(
  node: LayoutNode,
  targetId: string,
  newId: string,
  direction: SplitDirection,
): LayoutNode {
  if (node.kind === "leaf") {
    if (node.id !== targetId) return node;
    return {
      kind: "split",
      direction,
      ratio: 0.5,
      children:
        direction === "horizontal"
          ? [
              { kind: "leaf", id: newId },
              { kind: "leaf", id: targetId },
            ]
          : [
              { kind: "leaf", id: targetId },
              { kind: "leaf", id: newId },
            ],
    };
  }
  return {
    ...node,
    children: [
      splitLeaf(node.children[0], targetId, newId, direction),
      splitLeaf(node.children[1], targetId, newId, direction),
    ],
  };
}

export function closeLeaf(node: LayoutNode, id: string): LayoutNode | null {
  if (node.kind === "leaf") return node.id === id ? null : node;
  const left = closeLeaf(node.children[0], id);
  const right = closeLeaf(node.children[1], id);
  if (left === null) return right;
  if (right === null) return left;
  return { ...node, children: [left, right] };
}

export function resizeLeaf(
  node: LayoutNode,
  id: string,
  kind: ResizeKind,
): { node: LayoutNode; changed: boolean } {
  const path = leafPath(node, id);
  if (!path) return { node, changed: false };
  const axis: SplitDirection = kind === "narrow" || kind === "widen" ? "horizontal" : "vertical";
  const widen = kind === "widen" || kind === "taller";
  for (let depth = path.length - 1; depth >= 0; depth -= 1) {
    const step = path[depth];
    if (step.node.kind !== "split" || step.node.direction !== axis) continue;
    const delta = (step.index === 0) === widen ? RATIO_STEP : -RATIO_STEP;
    const next = step.node.ratio + delta;
    if (next < RATIO_MIN - 1e-9 || next > RATIO_MAX + 1e-9) return { node, changed: false };
    const ratio = Math.min(RATIO_MAX, Math.max(RATIO_MIN, Math.round(next * 1e9) / 1e9));
    return { node: replaceRatioAt(node, path, depth, ratio), changed: true };
  }
  return { node, changed: false };
}

function replaceRatioAt(
  node: LayoutNode,
  steps: PathStep[],
  depth: number,
  ratio: number,
): LayoutNode {
  if (node.kind !== "split") return node;
  if (depth === 0) return { ...node, ratio };
  const [head, ...rest] = steps;
  if (head.node !== node) return node;
  return head.index === 0
    ? {
        ...node,
        children: [replaceRatioAt(node.children[0], rest, depth - 1, ratio), node.children[1]],
      }
    : {
        ...node,
        children: [node.children[0], replaceRatioAt(node.children[1], rest, depth - 1, ratio)],
      };
}

type PathStep = { node: LayoutNode; index: 0 | 1 };

function leafPath(node: LayoutNode, id: string): PathStep[] | null {
  if (node.kind === "leaf") return node.id === id ? [] : null;
  const left = leafPath(node.children[0], id);
  if (left) return [{ node, index: 0 }, ...left];
  const right = leafPath(node.children[1], id);
  if (right) return [{ node, index: 1 }, ...right];
  return null;
}

export function moveLeaf(node: LayoutNode, id: string, edge: MoveEdge): LayoutNode {
  const ids = layoutIds(node);
  if (ids.length <= 1 || !ids.includes(id)) return node;
  const detached = detachLeaf(node, id);
  if (!detached || detached.rest === null) return node;
  const leaf = detached.leaf;
  const rest = detached.rest;
  const direction: SplitDirection = edge === "left" || edge === "right" ? "horizontal" : "vertical";
  const first = edge === "left" || edge === "up";
  if (rest.kind === "split" && rest.direction === direction) {
    const children = flattenSame(rest, direction);
    const count = children.length + 1;
    if (count <= 10) {
      const ordered = first ? [leaf, ...children] : [...children, leaf];
      return equalRow(ordered, direction);
    }
  }
  return {
    kind: "split",
    direction,
    ratio: 0.5,
    children: first ? [leaf, rest] : [rest, leaf],
  };
}

function detachLeaf(
  node: LayoutNode,
  id: string,
): { rest: LayoutNode | null; leaf: LayoutLeaf } | null {
  if (node.kind === "leaf") return node.id === id ? { rest: null, leaf: node } : null;
  const left = detachLeaf(node.children[0], id);
  if (left)
    return {
      rest:
        left.rest === null
          ? node.children[1]
          : { ...node, children: [left.rest, node.children[1]] },
      leaf: left.leaf,
    };
  const right = detachLeaf(node.children[1], id);
  if (right)
    return {
      rest:
        right.rest === null
          ? node.children[0]
          : { ...node, children: [node.children[0], right.rest] },
      leaf: right.leaf,
    };
  return null;
}

function flattenSame(node: LayoutNode, direction: SplitDirection): LayoutNode[] {
  if (node.kind === "leaf") return [node];
  if (node.direction !== direction) return [node];
  return [...flattenSame(node.children[0], direction), ...flattenSame(node.children[1], direction)];
}

function equalRow(nodes: LayoutNode[], direction: SplitDirection): LayoutNode {
  if (nodes.length === 1) return nodes[0];
  const [first, ...rest] = nodes;
  return {
    kind: "split",
    direction,
    ratio: 1 / nodes.length,
    children: [first, equalRow(rest, direction)],
  };
}

export function layoutRects(node: LayoutNode): Map<string, Rect> {
  const rects = new Map<string, Rect>();
  const visit = (current: LayoutNode, rect: Rect) => {
    if (current.kind === "leaf") {
      rects.set(current.id, rect);
      return;
    }
    if (current.direction === "vertical") {
      const middle = rect.top + (rect.bottom - rect.top) * current.ratio;
      visit(current.children[0], { ...rect, bottom: middle });
      visit(current.children[1], { ...rect, top: middle });
    } else {
      const middle = rect.left + (rect.right - rect.left) * current.ratio;
      visit(current.children[0], { ...rect, right: middle });
      visit(current.children[1], { ...rect, left: middle });
    }
  };
  visit(node, { left: 0, top: 0, right: 1, bottom: 1 });
  return rects;
}

const EPSILON = 1e-9;

export function neighborOf(
  node: LayoutNode,
  id: string,
  direction: LayoutDirection,
): string | null {
  const rects = layoutRects(node);
  const current = rects.get(id);
  if (!current) return null;
  const order = layoutIds(node);
  const candidates: { id: string; distance: number; overlap: number; index: number }[] = [];
  for (const candidate of order) {
    if (candidate === id) continue;
    const rect = rects.get(candidate)!;
    let distance: number;
    let overlap: number;
    if (direction === "left") {
      if (rect.right > current.left + EPSILON) continue;
      distance = current.left - rect.right;
      overlap = Math.min(current.bottom, rect.bottom) - Math.max(current.top, rect.top);
    } else if (direction === "right") {
      if (rect.left < current.right - EPSILON) continue;
      distance = rect.left - current.right;
      overlap = Math.min(current.bottom, rect.bottom) - Math.max(current.top, rect.top);
    } else if (direction === "up") {
      if (rect.bottom > current.top + EPSILON) continue;
      distance = current.top - rect.bottom;
      overlap = Math.min(current.right, rect.right) - Math.max(current.left, rect.left);
    } else {
      if (rect.top < current.bottom - EPSILON) continue;
      distance = rect.top - current.bottom;
      overlap = Math.min(current.right, rect.right) - Math.max(current.left, rect.left);
    }
    if (overlap <= EPSILON) continue;
    candidates.push({ id: candidate, distance, overlap, index: order.indexOf(candidate) });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => a.distance - b.distance || b.overlap - a.overlap || a.index - b.index);
  return candidates[0].id;
}

export function saveLayout(node: LayoutNode): unknown {
  if (node.kind === "leaf") return { kind: "leaf", id: node.id };
  return {
    kind: "split",
    direction: node.direction,
    ratio: node.ratio,
    children: [saveLayout(node.children[0]), saveLayout(node.children[1])],
  };
}

function restoreRatio(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0.5;
  return Math.min(RATIO_MAX, Math.max(RATIO_MIN, value));
}

export function restoreLayout(value: unknown): LayoutNode | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as { kind?: unknown; id?: unknown; direction?: unknown; children?: unknown };
  if (raw.kind === "leaf") {
    return typeof raw.id === "string" && raw.id !== "" ? { kind: "leaf", id: raw.id } : null;
  }
  if (raw.kind === "split") {
    if (raw.direction !== "vertical" && raw.direction !== "horizontal") return null;
    if (!Array.isArray(raw.children) || raw.children.length !== 2) return null;
    const left = restoreLayout(raw.children[0]);
    const right = restoreLayout(raw.children[1]);
    if (!left || !right) return null;
    const ids = [...layoutIds(left), ...layoutIds(right)];
    if (new Set(ids).size !== ids.length) return null;
    const ratio = restoreRatio((raw as { ratio?: unknown }).ratio);
    return { kind: "split", direction: raw.direction, ratio, children: [left, right] };
  }
  return null;
}

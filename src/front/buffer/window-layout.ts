export type SplitDirection = "vertical" | "horizontal";
export type LayoutDirection = "left" | "right" | "up" | "down";
export type LayoutLeaf = { kind: "leaf"; id: string };
export type LayoutSplit = {
  kind: "split";
  direction: SplitDirection;
  children: [LayoutNode, LayoutNode];
};
export type LayoutNode = LayoutLeaf | LayoutSplit;
export type Rect = { left: number; top: number; right: number; bottom: number };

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

export function layoutRects(node: LayoutNode): Map<string, Rect> {
  const rects = new Map<string, Rect>();
  const visit = (current: LayoutNode, rect: Rect) => {
    if (current.kind === "leaf") {
      rects.set(current.id, rect);
      return;
    }
    if (current.direction === "vertical") {
      const middle = (rect.top + rect.bottom) / 2;
      visit(current.children[0], { ...rect, bottom: middle });
      visit(current.children[1], { ...rect, top: middle });
    } else {
      const middle = (rect.left + rect.right) / 2;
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
    children: [saveLayout(node.children[0]), saveLayout(node.children[1])],
  };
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
    return { kind: "split", direction: raw.direction, children: [left, right] };
  }
  return null;
}

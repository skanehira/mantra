/**
 * 分割ウィンドウの並びの約束を、操作の列のあとに利用者に見える配置と割合で確かめる。
 * 操作は `:new` / `:vnew` の分割、`Ctrl+w c` の閉じる、`Ctrl+r` のリサイズ、`Ctrl+w H/J/K/L` の端への移動、
 * `Ctrl+w h/j/k/l` のフォーカス移動、再読み込みの復元で、各操作のあとの並び順と矩形を観測する。
 * 対象は `src/front/buffer/window-layout.ts` のすべての関数である。
 *
 * ```ts
 * splitLeaf(tree, 'a', 'b', 'vertical') // → a の下に b が半分の高さで入り、ほかのウィンドウの大きさは変わらない
 * closeLeaf(tree, 'a') // → a が外れ、隣のウィンドウがその場所を引き継ぐ。最後の 1 つなら null
 * resizeLeaf(tree, 'a', 'widen') // → a を収めているいちばん近い左右の分割の割合が 0.05 増える。0.9 を超えるなら変わらない
 * moveLeaf(tree, 'a', 'up') // → a が上端いっぱいになり、同じ向きの行が 10 個以下なら等分、それ以外は半分ずつ
 * neighborOf(tree, 'a', 'right') // → 右側で範囲が重なるウィンドウのうち、いちばん近いもの
 * restoreLayout(saveLayout(tree)) // → 同じ木。壊れた保存は null、割合は 0.5 や 0.1〜0.9 に直す
 * ```
 *
 * 3 つのウィンドウが横に並び、幅が左から 20%・50%・30% のとき、左端のウィンドウで `Ctrl+w H` を押すと
 * 3 つとも約 1/3 幅になる。すでに端にあるウィンドウを端へ移しても、同じ行のウィンドウを等分し直す。
 *
 * 木は葉 (分割ウィンドウ) と、上下か左右の向きと割合を持つ分割の節で組む。割合は前の子 (上か左) が占める分で、
 * 各操作のあとの木を独立したモデルが同じ規則から組み直し、並び順と矩形を比べる。モデルが持つのは木 1 つで、
 * 操作のたびに木を進め、葉の矩形は根から割合を掛けて求める。隣の判定は全候補を総当たりして選ぶ。
 * 観測は操作ごとに 1 件で、並び順・矩形・割合・戻り値 (閉じるの null か木か、リサイズの changed、隣の id、
 * 復元の木か null) を持つ。比べる前に数値を 6 桁に丸める。割合は 0.05 刻みや 1/n で、浮動小数点の誤差だけが
 * 違う値を設計書どおりの値として扱うためである。
 *
 * 約束 (すべて docs/design/features/window-manager.md から):
 * - 分割: 新しい葉は元の葉の下 (vertical) か左 (horizontal) に割合 0.5 で入り、ほかの葉の矩形は変わらない。
 * - 閉じる: 閉じた葉は木から外れ、親の分割の節は残った兄弟の木に置き換わる。葉が 1 つなら null を返す。
 * - 不変条件: どの操作のあとも葉は 1 つ以上、id は重複せず、割合は 0.1〜0.9、矩形は重ならず画面全体を覆う。
 * - リサイズ: 葉から上へたどって最初に見つかる同じ向きの分割の節の割合だけを 0.05 変える。前の子なら広げるキーで +、
 *   後ろの子なら −。向きが合わないときや 0.1 を下回る・0.9 を超えるときは変えず changed を false にする。
 * - 移動: 残った木の一番上の向きが移す向きと同じで、同じ向きの節を平らに並べた子が 10 個以下なら端に足して等分する。
 *   向きが違う・残りが 1 つの葉・11 個以上のときは半分ずつ。ほかの向きの節の割合は変えない。
 * - 隣: 移る向きの側で範囲が重なる候補のうち、向かい合う端が近いもの、同じなら重なりが大きいもの、次に並び順で先のもの。
 * - 復元: saveLayout の保存は同じ木に戻る。割合が無いか有限でない数値は 0.5、0.1〜0.9 の外は近い端に直す。
 *   形の壊れた保存と id が重複する保存は null。
 * - 例外: 正当な木と既存の葉への操作は、どの関数も例外を投げずに値を返す。
 * - 存在しない id: 木に無い id を渡されたときは、resizeLeaf は changed を false にし、moveLeaf・closeLeaf・splitLeaf は
 *   木を変えず、neighborOf は null を返す (決定)。
 *
 * 境界は constructed history で毎回通す: 1 つの葉からの分割と入れ子の葉の分割、最後の葉を閉じる操作、
 * 葉の兄弟と部分木の兄弟の閉じる、割合が 0.1 / 0.9 にちょうど届くリサイズと止まるリサイズ、
 * 向きの合う分割が無いリサイズ、入れ子の分割のリサイズ、行が 10 個と 11 個の移動、向きが違う移動、
 * 残りが 1 つの葉の移動、端にある葉の移動、入れ子の同じ向きの行の平坦化、隣の候補が無い場合と tie の両方、
 * 保存の割合の欠落・非有限・範囲外・id の重複・形の壊れ。
 *
 * 限界: 存在しない id や壊れた木 (id の重複など) を渡す入力は文法で作らない。フォーカスの移り先のうち、
 * 横のファイル・左のツリー・右のウィンドウへの移動、同じ画面を 2 つの分割ウィンドウに開かない約束、
 * 右のウィンドウの幅、キーの割り当て、sessionStorage への保存はコントローラと別の部品の責務なので確かめない。
 */

import fc from "fast-check";
import {
  differs,
  oracleProperty,
  pass,
  violation,
  type Observation,
  type Verdict,
} from "@tanstack/oracles";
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
  type Rect,
  type ResizeKind,
  type SplitDirection,
} from "./window-layout";

// -- 1. Law names and authorities ---------------------------------------------

const SOURCE = "docs/design/features/window-manager.md";
const SPLIT_LAW = "split placement";
const CLOSE_LAW = "close keeps the rest";
const INVARIANT_LAW = "layout invariants";
const RESIZE_LAW = "resize";
const MOVE_LAW = "move to edge";
const NEIGHBOR_LAW = "neighbor choice";
const RESTORE_LAW = "save and restore";
const NO_THROW_LAW = "no throw on valid input";

const SPLIT_AUTHORITY = `${SOURCE}「分割の木と不変条件」: 「:new で会話を始めると、操作中の分割ウィンドウを上下に分け、元の分割ウィンドウを上、新しい分割ウィンドウを下に置く。:vnew で会話を始めると、左右に分け、元を右、新しい方を左に置く」「新しく作る分割の節の割合は 0.5 とする」`;
const CLOSE_AUTHORITY = `${SOURCE}「閉じる」: 「閉じた分割ウィンドウは木から外し、親の分割の節は残った兄弟の分割の木に置き換える」「閉じた後は、分割ウィンドウの並び順で次 (後ろが無ければ前) の分割ウィンドウにフォーカスを移す。分割が 0 になることはない」`;
const INVARIANT_AUTHORITY = `${SOURCE}「分割の木と不変条件」: 不変条件 1 (分割の木は 1 つ以上の分割ウィンドウを持つ)・4 (大きさは木の形と割合で決まる)・5 (各分割の節の割合は 0.1 以上 0.9 以下) と「この約束は、分割・閉じる・フォーカスの移動・リサイズ・移動・画面の移動の後に確かめる」`;
const RESIZE_AUTHORITY = `${SOURCE}「リサイズモード」: 「幅を変えるキーは、フォーカス中の分割ウィンドウから上へたどって最初に見つかる左右の分割の節の割合を変える」「フォーカス中の分割ウィンドウが前の子 (左か上) にいるときは、広げるキーで割合を 0.05 増やし、狭めるキーで 0.05 減らす。後ろの子 (右か下) にいるときは、広げるキーで割合を 0.05 減らし、狭めるキーで 0.05 増やす」「0.05 変えた後の割合が 0.1 未満か 0.9 を超えるときは、何も変えない」`;
const MOVE_AUTHORITY = `${SOURCE}「分割ウィンドウの移動」: 並べ替えの手順の 1〜4 (外す、残った木の一番上の向きが同じなら平らに並べた子の数が 10 個以下で端に足して等分、11 個以上か向きが違うか残りが 1 つの葉なら半分ずつ) と「残った木の中の、ほかの向きの節の割合は変えない」`;
const NEIGHBOR_AUTHORITY = `${SOURCE}「分割ウィンドウの間の移動」: 「左右の隣は、移る向きの側にあり、上下の範囲が重なる分割ウィンドウだけを候補にする。上下の隣は、移る向きの側にあり、左右の範囲が重なる分割ウィンドウだけを候補にする…候補が複数あるときは、いちばん近いものへ移る。近さが同じなら重なりが大きいもの、それも同じなら並び順で先のものへ移る」`;
const RESTORE_AUTHORITY = `${SOURCE}「記憶の置き場所」: 「割合を持たない分割の節は、割合を 0.5 として読む。有限の数値でない割合 (NaN や Infinity) は 0.5 とし、0.1 から 0.9 の外の数値は近い端に収める」と「分割の構成・フォーカス・大きさはタブごとに覚えて再読み込みで戻る」、既存テスト src/front/buffer/window-layout.prop.test.ts「形の壊れた保存は読み込まない」`;
const NO_THROW_AUTHORITY = `src/front/buffer/window-layout.ts の関数の契約 (戻り値の型) と ${SOURCE}「分割の木と不変条件」の不変条件 1`;

const LIMIT_LEGAL_INPUT =
  "存在しない id や、id の重複した木を渡す入力は文法で作らない。画面の大きさによる描画は確かめない。";

// -- 2. Model (independent of production) -------------------------------------

/** モデルの木。葉 (分割ウィンドウ) と、向き・割合・2 つの子を持つ分割の節。 */
type MLeaf = { kind: "leaf"; id: string };
type MSplit = { kind: "split"; direction: SplitDirection; ratio: number; children: [MNode, MNode] };
type MNode = MLeaf | MSplit;

// 設計書の値。production の定数は import しない (モデルは production を読まない)。
const MIN_RATIO = 0.1;
const MAX_RATIO = 0.9;
const RATIO_STEP = 0.05;
const ROW_LIMIT = 10;
/** 0.05 の足し引きで生じる浮動小数点の誤差 (1e-16 程度) だけを許す幅。 */
const FLOAT_NOISE = 1e-14;

const mLeaf = (id: string): MLeaf => ({ kind: "leaf", id });

/** 木を左上から右下へたどった葉の並び順 (設計書の不変条件 6)。 */
function mIds(node: MNode): string[] {
  return node.kind === "leaf" ? [node.id] : [...mIds(node.children[0]), ...mIds(node.children[1])];
}

/** 各葉の矩形。根を [0,1]² として、上下の分割は上から、左右の分割は左から割合を掛ける。 */
function mRects(
  node: MNode,
  rect: Rect = { left: 0, top: 0, right: 1, bottom: 1 },
  out: Record<string, Rect> = {},
): Record<string, Rect> {
  if (node.kind === "leaf") {
    out[node.id] = rect;
    return out;
  }
  if (node.direction === "vertical") {
    const middle = rect.top + (rect.bottom - rect.top) * node.ratio;
    mRects(node.children[0], { ...rect, bottom: middle }, out);
    mRects(node.children[1], { ...rect, top: middle }, out);
  } else {
    const middle = rect.left + (rect.right - rect.left) * node.ratio;
    mRects(node.children[0], { ...rect, right: middle }, out);
    mRects(node.children[1], { ...rect, left: middle }, out);
  }
  return out;
}

/** 木のすべての分割の節の割合。 */
function mRatios(node: MNode, out: number[] = []): number[] {
  if (node.kind === "split") {
    out.push(node.ratio);
    mRatios(node.children[0], out);
    mRatios(node.children[1], out);
  }
  return out;
}

type MPathStep = { node: MSplit; index: 0 | 1 };

/** 根から葉 id までの分割の節と、そのどちらの子にいるか。無ければ null。 */
function mPath(node: MNode, id: string): MPathStep[] | null {
  if (node.kind === "leaf") return node.id === id ? [] : null;
  const left = mPath(node.children[0], id);
  if (left) return [{ node, index: 0 }, ...left];
  const right = mPath(node.children[1], id);
  if (right) return [{ node, index: 1 }, ...right];
  return null;
}

/** path の depth 番目の分割の節の割合を ratio にした木を返す。 */
function mSetRatio(node: MNode, path: MPathStep[], depth: number, ratio: number): MNode {
  if (node.kind !== "split") return node;
  if (depth === 0)
    return { kind: "split", direction: node.direction, ratio, children: node.children };
  const index = path[0]!.index;
  const rest = path.slice(1);
  return {
    kind: "split",
    direction: node.direction,
    ratio: node.ratio,
    children:
      index === 0
        ? [mSetRatio(node.children[0], rest, depth - 1, ratio), node.children[1]]
        : [node.children[0], mSetRatio(node.children[1], rest, depth - 1, ratio)],
  };
}

/** 葉 targetId を新しい葉 newId で分ける。vertical は下、horizontal は左に新しい葉を置き、割合は 0.5。 */
function mSplit(node: MNode, targetId: string, newId: string, direction: SplitDirection): MNode {
  if (node.kind === "leaf") {
    if (node.id !== targetId) return node;
    return {
      kind: "split",
      direction,
      ratio: 0.5,
      children:
        direction === "horizontal"
          ? [mLeaf(newId), mLeaf(targetId)]
          : [mLeaf(targetId), mLeaf(newId)],
    };
  }
  return {
    kind: "split",
    direction: node.direction,
    ratio: node.ratio,
    children: [
      mSplit(node.children[0], targetId, newId, direction),
      mSplit(node.children[1], targetId, newId, direction),
    ],
  };
}

/** 葉 id を外し、親の分割の節を残った兄弟に置き換える。最後の葉なら null。 */
function mClose(node: MNode, id: string): MNode | null {
  if (node.kind === "leaf") return node.id === id ? null : node;
  const left = mClose(node.children[0], id);
  const right = mClose(node.children[1], id);
  if (left === null) return right;
  if (right === null) return left;
  return { kind: "split", direction: node.direction, ratio: node.ratio, children: [left, right] };
}

/** 葉 id から上へたどって最初に見つかる同じ向きの分割の節の割合を 0.05 変える。変えないときは changed が false。 */
function mResize(node: MNode, id: string, kind: ResizeKind): { node: MNode; changed: boolean } {
  const path = mPath(node, id);
  if (!path) return { node, changed: false };
  const axis: SplitDirection = kind === "narrow" || kind === "widen" ? "horizontal" : "vertical";
  const grow = kind === "widen" || kind === "taller";
  for (let depth = path.length - 1; depth >= 0; depth -= 1) {
    const step = path[depth]!;
    if (step.node.direction !== axis) continue;
    const delta = (step.index === 0) === grow ? RATIO_STEP : -RATIO_STEP;
    const next = step.node.ratio + delta;
    if (next < MIN_RATIO - FLOAT_NOISE || next > MAX_RATIO + FLOAT_NOISE) {
      return { node, changed: false };
    }
    const ratio = Math.min(MAX_RATIO, Math.max(MIN_RATIO, Math.round(next * 1e9) / 1e9));
    return { node: mSetRatio(node, path, depth, ratio), changed: true };
  }
  return { node, changed: false };
}

/** 葉 id を木から外し、残った木と外した葉を返す。 */
function mDetach(node: MNode, id: string): { rest: MNode | null; leaf: MLeaf } | null {
  if (node.kind === "leaf") return node.id === id ? { rest: null, leaf: node } : null;
  const left = mDetach(node.children[0], id);
  if (left) {
    return {
      rest:
        left.rest === null
          ? node.children[1]
          : {
              kind: "split",
              direction: node.direction,
              ratio: node.ratio,
              children: [left.rest, node.children[1]],
            },
      leaf: left.leaf,
    };
  }
  const right = mDetach(node.children[1], id);
  if (right) {
    return {
      rest:
        right.rest === null
          ? node.children[0]
          : {
              kind: "split",
              direction: node.direction,
              ratio: node.ratio,
              children: [node.children[0], right.rest],
            },
      leaf: right.leaf,
    };
  }
  return null;
}

/** 同じ向きの分割の節を平らに並べたときの子。違う向きの節と葉はそのまま 1 つの子。 */
function mRowChildren(node: MNode, direction: SplitDirection): MNode[] {
  if (node.kind === "leaf" || node.direction !== direction) return [node];
  return [
    ...mRowChildren(node.children[0], direction),
    ...mRowChildren(node.children[1], direction),
  ];
}

/** n 個の子を等分する。最初の節の割合を 1/n、次の節を 1/(n-1)、最後の 2 つを 1/2 とする。 */
function mEqualRow(nodes: MNode[], direction: SplitDirection): MNode {
  if (nodes.length === 1) return nodes[0]!;
  const [first, ...rest] = nodes;
  return {
    kind: "split",
    direction,
    ratio: 1 / nodes.length,
    children: [first!, mEqualRow(rest, direction)],
  };
}

/** 葉 id を端へ移す。同じ向きの行が 10 個以下なら端に足して等分し、それ以外は半分ずつにする。 */
function mMove(node: MNode, id: string, edge: MoveEdge): MNode {
  const ids = mIds(node);
  if (ids.length <= 1 || !ids.includes(id)) return node;
  const detached = mDetach(node, id);
  if (!detached || detached.rest === null) return node;
  const direction: SplitDirection = edge === "left" || edge === "right" ? "horizontal" : "vertical";
  const first = edge === "left" || edge === "up";
  const { rest, leaf } = detached;
  if (rest.kind === "split" && rest.direction === direction) {
    const children = mRowChildren(rest, direction);
    if (children.length + 1 <= ROW_LIMIT) {
      return mEqualRow(first ? [leaf, ...children] : [...children, leaf], direction);
    }
  }
  return { kind: "split", direction, ratio: 0.5, children: first ? [leaf, rest] : [rest, leaf] };
}

type NeighborCandidate = { id: string; distance: number; overlap: number; index: number };

/** 移る向きの側で範囲が重なる候補を、近さ・重なり・並び順の順に並べて返す。 */
function neighborCandidates(
  node: MNode,
  id: string,
  direction: LayoutDirection,
): NeighborCandidate[] {
  const rects = mRects(node);
  const current = rects[id];
  if (!current) return [];
  const order = mIds(node);
  const out: NeighborCandidate[] = [];
  for (const [index, candidate] of order.entries()) {
    if (candidate === id) continue;
    const rect = rects[candidate]!;
    let distance: number;
    let overlap: number;
    if (direction === "left") {
      if (rect.right > current.left) continue;
      distance = current.left - rect.right;
      overlap = Math.min(current.bottom, rect.bottom) - Math.max(current.top, rect.top);
    } else if (direction === "right") {
      if (rect.left < current.right) continue;
      distance = rect.left - current.right;
      overlap = Math.min(current.bottom, rect.bottom) - Math.max(current.top, rect.top);
    } else if (direction === "up") {
      if (rect.bottom > current.top) continue;
      distance = current.top - rect.bottom;
      overlap = Math.min(current.right, rect.right) - Math.max(current.left, rect.left);
    } else {
      if (rect.top < current.bottom) continue;
      distance = rect.top - current.bottom;
      overlap = Math.min(current.right, rect.right) - Math.max(current.left, rect.left);
    }
    if (overlap <= 0) continue;
    out.push({ id: candidate, distance, overlap, index });
  }
  out.sort((a, b) => a.distance - b.distance || b.overlap - a.overlap || a.index - b.index);
  return out;
}

/** 隣の葉。候補が無ければ null。 */
function mNeighbor(node: MNode, id: string, direction: LayoutDirection): string | null {
  const candidates = neighborCandidates(node, id, direction);
  return candidates.length ? candidates[0]!.id : null;
}

/** 保存の割合。数値でない・有限でない値は 0.5、範囲の外は近い端に収める。 */
function mRatio(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0.5;
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, value));
}

/** 保存された値を木として読む。形が壊れているか id が重複していれば null。 */
function mRestore(value: unknown): MNode | null {
  if (value === null || typeof value !== "object") return null;
  const raw = value as {
    kind?: unknown;
    id?: unknown;
    direction?: unknown;
    ratio?: unknown;
    children?: unknown;
  };
  if (raw.kind === "leaf") {
    return typeof raw.id === "string" && raw.id !== "" ? mLeaf(raw.id) : null;
  }
  if (raw.kind === "split") {
    if (raw.direction !== "vertical" && raw.direction !== "horizontal") return null;
    if (!Array.isArray(raw.children) || raw.children.length !== 2) return null;
    const left = mRestore(raw.children[0]);
    const right = mRestore(raw.children[1]);
    if (left === null || right === null) return null;
    const ids = [...mIds(left), ...mIds(right)];
    if (new Set(ids).size !== ids.length) return null;
    return {
      kind: "split",
      direction: raw.direction,
      ratio: mRatio(raw.ratio),
      children: [left, right],
    };
  }
  return null;
}

// -- 3. Plan, histories and legality ------------------------------------------

type SplitSpec = { target: number; direction: SplitDirection };
type ResizeSpec = { target: number; how: ResizeKind };
type MoveSpec = { target: number; edge: MoveEdge };
type NeighborSpec = { target: number; direction: LayoutDirection };
type SetupSpec =
  | { kind: "split"; target: number; direction: SplitDirection }
  | { kind: "move"; target: number; edge: MoveEdge }
  | { kind: "resize"; target: number; how: ResizeKind }
  | { kind: "restore"; value: unknown };
type OpSpec =
  | { kind: "split"; target: number; direction: SplitDirection }
  | { kind: "close"; target: number }
  | { kind: "resize"; target: number; how: ResizeKind }
  | { kind: "move"; target: number; edge: MoveEdge };

/** 計画の操作。葉は解決済みの id で指し、新しい葉の id は決まった順に振る。 */
type PlanOp =
  | { kind: "split"; id: string; newId: string; direction: SplitDirection }
  | { kind: "close"; id: string }
  | { kind: "resize"; id: string; how: ResizeKind }
  | { kind: "move"; id: string; edge: MoveEdge }
  | { kind: "neighbor"; id: string; direction: LayoutDirection }
  | { kind: "restore-roundtrip" }
  | { kind: "restore-value"; value: unknown };

type Plan = { ops: PlanOp[] };

/** 番号で葉を指す歴史を、いまの木の葉の並び順に当てはめて id にする (shrinking 後も合法に保つ)。 */
function leafAt(tree: MNode, index: number): string {
  const ids = mIds(tree);
  return ids[((index % ids.length) + ids.length) % ids.length]!;
}

function splitOps(
  tree: MNode,
  next: number,
  specs: SplitSpec[],
): { tree: MNode; next: number; ops: PlanOp[] } {
  let current = tree;
  let nextId = next;
  const ops: PlanOp[] = [];
  for (const spec of specs) {
    const id = leafAt(current, spec.target);
    const newId = `w${nextId++}`;
    ops.push({ kind: "split", id, newId, direction: spec.direction });
    current = mSplit(current, id, newId, spec.direction);
  }
  return { tree: current, next: nextId, ops };
}

function setupOps(
  tree: MNode,
  next: number,
  specs: SetupSpec[],
): { tree: MNode; next: number; ops: PlanOp[] } {
  let current = tree;
  let nextId = next;
  const ops: PlanOp[] = [];
  for (const spec of specs) {
    if (spec.kind === "restore") {
      ops.push({ kind: "restore-value", value: spec.value });
      const restored = mRestore(spec.value);
      if (restored !== null) current = restored;
      continue;
    }
    const id = leafAt(current, spec.target);
    if (spec.kind === "split") {
      const newId = `w${nextId++}`;
      ops.push({ kind: "split", id, newId, direction: spec.direction });
      current = mSplit(current, id, newId, spec.direction);
    } else if (spec.kind === "move") {
      ops.push({ kind: "move", id, edge: spec.edge });
      current = mMove(current, id, spec.edge);
    } else {
      ops.push({ kind: "resize", id, how: spec.how });
      current = mResize(current, id, spec.how).node;
    }
  }
  return { tree: current, next: nextId, ops };
}

function opSpecs(
  tree: MNode,
  next: number,
  specs: OpSpec[],
): { tree: MNode; next: number; ops: PlanOp[] } {
  let current = tree;
  let nextId = next;
  const ops: PlanOp[] = [];
  for (const spec of specs) {
    const id = leafAt(current, spec.target);
    if (spec.kind === "split") {
      const newId = `w${nextId++}`;
      ops.push({ kind: "split", id, newId, direction: spec.direction });
      current = mSplit(current, id, newId, spec.direction);
    } else if (spec.kind === "close") {
      ops.push({ kind: "close", id });
      const closed = mClose(current, id);
      if (closed !== null) current = closed;
    } else if (spec.kind === "resize") {
      ops.push({ kind: "resize", id, how: spec.how });
      current = mResize(current, id, spec.how).node;
    } else {
      ops.push({ kind: "move", id, edge: spec.edge });
      current = mMove(current, id, spec.edge);
    }
  }
  return { tree: current, next: nextId, ops };
}

type SplitHistory = { splits: SplitSpec[] };
type CloseHistory = { splits: SplitSpec[]; closes: number[] };
type ResizeHistory = { setup: SetupSpec[]; resizes: ResizeSpec[] };
type MoveHistory = { setup: SetupSpec[]; moves: MoveSpec[] };
type NeighborHistory = { setup: SetupSpec[]; queries: NeighborSpec[] };
type OpHistory = { ops: OpSpec[] };
type RestoreCheck = { kind: "roundtrip" } | { kind: "value"; value: unknown };
type RestoreHistory = { splits: SplitSpec[]; checks: RestoreCheck[] };
type NoThrowHistory = { ops: OpSpec[]; restores: unknown[] };

const directionArb = fc.constantFrom<SplitDirection>("vertical", "horizontal");
const resizeKindArb = fc.constantFrom<ResizeKind>("narrow", "widen", "shorter", "taller");
const moveEdgeArb = fc.constantFrom<MoveEdge>("left", "right", "up", "down");
const layoutDirectionArb = fc.constantFrom<LayoutDirection>("left", "right", "up", "down");
const indexArb = fc.integer({ min: 0, max: 50 });

const splitSpecArb: fc.Arbitrary<SplitSpec> = fc.record({
  target: indexArb,
  direction: directionArb,
});
const opSpecArb: fc.Arbitrary<OpSpec> = fc.oneof(
  fc.record({ kind: fc.constant("split"), target: indexArb, direction: directionArb }),
  fc.record({ kind: fc.constant("close"), target: indexArb }),
  fc.record({ kind: fc.constant("resize"), target: indexArb, how: resizeKindArb }),
  fc.record({ kind: fc.constant("move"), target: indexArb, edge: moveEdgeArb }),
);

const ratioArb = fc.constantFrom<unknown>(
  NaN,
  Infinity,
  -Infinity,
  -1,
  0,
  0.05,
  0.1,
  0.149999999,
  0.1499999999,
  0.14999999999999,
  0.15,
  0.35,
  0.5,
  0.85,
  0.85000000000001,
  0.8500000005,
  0.850000001,
  0.9,
  0.95,
  5,
  "0.5",
  null,
);
const leafIdArb = fc.constantFrom("a", "b", "", "w0", "w1");
const leafArb = fc.record({ kind: fc.constant("leaf"), id: leafIdArb });
const badSaveArb = fc.constantFrom<unknown>(null, 0, "x", true);
const innerSaveArb: fc.Arbitrary<unknown> = fc.oneof(
  badSaveArb,
  leafArb,
  fc.record(
    {
      kind: fc.constant("split"),
      direction: fc.constantFrom("vertical", "horizontal", "diagonal"),
      ratio: ratioArb,
      children: fc.tuple(leafArb, leafArb),
    },
    { requiredKeys: ["kind", "direction", "children"] },
  ),
);
const restoreValueArb: fc.Arbitrary<unknown> = fc.oneof(
  badSaveArb,
  leafArb,
  fc.record({ kind: fc.constant("leaf") }),
  fc.record(
    {
      kind: fc.constant("split"),
      direction: fc.constantFrom("vertical", "horizontal", "diagonal"),
      ratio: ratioArb,
      children: fc.tuple(innerSaveArb, innerSaveArb),
    },
    { requiredKeys: ["kind", "direction", "children"] },
  ),
  fc.record({
    kind: fc.constant("split"),
    direction: fc.constantFrom("vertical", "horizontal"),
    children: fc.tuple(leafArb, leafArb, leafArb),
  }),
  fc.record({
    kind: fc.constantFrom("other", "column"),
    direction: fc.constantFrom("vertical", "horizontal"),
    ratio: ratioArb,
    children: fc.tuple(leafArb, leafArb),
  }),
);
const setupSpecArb: fc.Arbitrary<SetupSpec> = fc.oneof(
  fc.record({ kind: fc.constant("split"), target: indexArb, direction: directionArb }),
  fc.record({ kind: fc.constant("move"), target: indexArb, edge: moveEdgeArb }),
  fc.record({ kind: fc.constant("resize"), target: indexArb, how: resizeKindArb }),
  fc.record({ kind: fc.constant("restore"), value: restoreValueArb }),
);

const splitHistoryArb: fc.Arbitrary<SplitHistory> = fc.record({
  splits: fc.array(splitSpecArb, { maxLength: 8 }),
});
const closeHistoryArb: fc.Arbitrary<CloseHistory> = fc.record({
  splits: fc.array(splitSpecArb, { maxLength: 6 }),
  closes: fc.array(indexArb, { maxLength: 6 }),
});
const resizeHistoryArb: fc.Arbitrary<ResizeHistory> = fc.record({
  setup: fc.array(setupSpecArb, { maxLength: 5 }),
  resizes: fc.array(fc.record({ target: indexArb, how: resizeKindArb }), { maxLength: 10 }),
});
const moveHistoryArb: fc.Arbitrary<MoveHistory> = fc.record({
  setup: fc.array(setupSpecArb, { maxLength: 10 }),
  moves: fc.array(fc.record({ target: indexArb, edge: moveEdgeArb }), { maxLength: 6 }),
});
const neighborHistoryArb: fc.Arbitrary<NeighborHistory> = fc.record({
  setup: fc.array(setupSpecArb, { maxLength: 6 }),
  queries: fc.array(fc.record({ target: indexArb, direction: layoutDirectionArb }), {
    maxLength: 6,
  }),
});
const opHistoryArb: fc.Arbitrary<OpHistory> = fc.record({
  ops: fc.array(opSpecArb, { maxLength: 12 }),
});
const restoreCheckArb: fc.Arbitrary<RestoreCheck> = fc.oneof(
  fc.record({ kind: fc.constant("roundtrip") }),
  fc.record({ kind: fc.constant("value"), value: restoreValueArb }),
);
const restoreHistoryArb: fc.Arbitrary<RestoreHistory> = fc.record({
  splits: fc.array(splitSpecArb, { maxLength: 5 }),
  checks: fc.array(restoreCheckArb, { maxLength: 5 }),
});
const noThrowHistoryArb: fc.Arbitrary<NoThrowHistory> = fc.record({
  ops: fc.array(opSpecArb, { maxLength: 6 }),
  restores: fc.array(restoreValueArb, { maxLength: 3 }),
});

function resolveSplitHistory(history: SplitHistory): Plan {
  return { ops: splitOps(mLeaf("w0"), 1, history.splits).ops };
}

function resolveCloseHistory(history: CloseHistory): Plan {
  const built = splitOps(mLeaf("w0"), 1, history.splits);
  let tree = built.tree;
  const ops = [...built.ops];
  for (const pick of history.closes) {
    const id = leafAt(tree, pick);
    ops.push({ kind: "close", id });
    const closed = mClose(tree, id);
    if (closed !== null) tree = closed;
  }
  return { ops };
}

function resolveResizeHistory(history: ResizeHistory): Plan {
  const built = setupOps(mLeaf("w0"), 1, history.setup);
  let tree = built.tree;
  const ops = [...built.ops];
  for (const spec of history.resizes) {
    const id = leafAt(tree, spec.target);
    ops.push({ kind: "resize", id, how: spec.how });
    tree = mResize(tree, id, spec.how).node;
  }
  return { ops };
}

function resolveMoveHistory(history: MoveHistory): Plan {
  const built = setupOps(mLeaf("w0"), 1, history.setup);
  let tree = built.tree;
  const ops = [...built.ops];
  for (const spec of history.moves) {
    const id = leafAt(tree, spec.target);
    ops.push({ kind: "move", id, edge: spec.edge });
    tree = mMove(tree, id, spec.edge);
  }
  return { ops };
}

function resolveNeighborHistory(history: NeighborHistory): Plan {
  const built = setupOps(mLeaf("w0"), 1, history.setup);
  const tree = built.tree;
  const ops = [...built.ops];
  for (const spec of history.queries) {
    ops.push({ kind: "neighbor", id: leafAt(tree, spec.target), direction: spec.direction });
  }
  return { ops };
}

function resolveOpHistory(history: OpHistory): Plan {
  return { ops: opSpecs(mLeaf("w0"), 1, history.ops).ops };
}

function resolveRestoreHistory(history: RestoreHistory): Plan {
  const built = splitOps(mLeaf("w0"), 1, history.splits);
  const ops = [...built.ops];
  for (const check of history.checks) {
    ops.push(
      check.kind === "roundtrip"
        ? { kind: "restore-roundtrip" }
        : { kind: "restore-value", value: check.value },
    );
  }
  return { ops };
}

function resolveNoThrowHistory(history: NoThrowHistory): Plan {
  const built = opSpecs(mLeaf("w0"), 1, history.ops);
  const ops = [...built.ops];
  for (const value of history.restores) ops.push({ kind: "restore-value", value });
  return { ops };
}

// -- 4. Reach: which declared states a plan enters ----------------------------

function leafInfo(tree: MNode, id: string): { depth: number; sibling: MNode } | null {
  if (tree.kind === "leaf") return null;
  for (const index of [0, 1] as const) {
    const child = tree.children[index];
    const sibling = tree.children[index === 0 ? 1 : 0];
    if (child.kind === "leaf") {
      if (child.id === id) return { depth: 1, sibling };
      continue;
    }
    const deeper = leafInfo(child, id);
    if (deeper) return { depth: deeper.depth + 1, sibling: deeper.sibling };
  }
  return null;
}

function splitStates(plan: Plan): string[] {
  const states = new Set<string>();
  let count = 1;
  for (const op of plan.ops) {
    if (op.kind !== "split") continue;
    states.add(count === 1 ? "split the first leaf" : "split a nested leaf");
    states.add(op.direction === "horizontal" ? "split horizontal" : "split vertical");
    count += 1;
  }
  return [...states];
}

function closeStates(plan: Plan): string[] {
  const states = new Set<string>();
  let tree: MNode = mLeaf("w0");
  for (const op of plan.ops) {
    if (op.kind === "split") {
      tree = mSplit(tree, op.id, op.newId, op.direction);
      continue;
    }
    if (op.kind !== "close") continue;
    if (mIds(tree).length === 1) {
      states.add("close the last leaf");
      continue;
    }
    const info = leafInfo(tree, op.id);
    if (info) {
      states.add(
        info.sibling.kind === "leaf" ? "close with a leaf sibling" : "close with a subtree sibling",
      );
      if (info.depth >= 2) states.add("close a nested leaf");
    }
    const closed = mClose(tree, op.id);
    if (closed !== null) tree = closed;
  }
  return [...states];
}

function resizeStates(plan: Plan): string[] {
  const states = new Set<string>();
  let tree: MNode = mLeaf("w0");
  for (const op of plan.ops) {
    if (op.kind === "split") {
      tree = mSplit(tree, op.id, op.newId, op.direction);
      continue;
    }
    if (op.kind === "move") {
      tree = mMove(tree, op.id, op.edge);
      continue;
    }
    if (op.kind === "restore-value") {
      const restored = mRestore(op.value);
      if (restored !== null) tree = restored;
      continue;
    }
    if (op.kind !== "resize") continue;
    const path = mPath(tree, op.id);
    if (path) {
      const axis: SplitDirection =
        op.how === "narrow" || op.how === "widen" ? "horizontal" : "vertical";
      const grow = op.how === "widen" || op.how === "taller";
      let found = -1;
      for (let depth = path.length - 1; depth >= 0; depth -= 1) {
        if (path[depth]!.node.direction === axis) {
          found = depth;
          break;
        }
      }
      if (found < 0) states.add("resize with no matching axis");
      else {
        const step = path[found]!;
        const next = step.node.ratio + ((step.index === 0) === grow ? RATIO_STEP : -RATIO_STEP);
        if (next < MIN_RATIO - FLOAT_NOISE) states.add("resize stops at the lower bound");
        else if (next > MAX_RATIO + FLOAT_NOISE) states.add("resize stops at the upper bound");
        else {
          const rounded = round6(Math.min(MAX_RATIO, Math.max(MIN_RATIO, next)));
          if (rounded === MIN_RATIO) states.add("resize reaches exactly the lower bound");
          else if (rounded === MAX_RATIO) states.add("resize reaches exactly the upper bound");
          else states.add("resize changes the nearest matching split");
          if (found > 0) states.add("resize adjusts a nested split");
        }
      }
    }
    tree = mResize(tree, op.id, op.how).node;
  }
  return [...states];
}

function moveStates(plan: Plan): string[] {
  const states = new Set<string>();
  let tree: MNode = mLeaf("w0");
  for (const op of plan.ops) {
    if (op.kind === "split") {
      tree = mSplit(tree, op.id, op.newId, op.direction);
      continue;
    }
    if (op.kind === "resize") {
      tree = mResize(tree, op.id, op.how).node;
      continue;
    }
    if (op.kind === "restore-value") {
      const restored = mRestore(op.value);
      if (restored !== null) tree = restored;
      continue;
    }
    if (op.kind !== "move") continue;
    const ids = mIds(tree);
    if (ids.length <= 1) states.add("move on a single leaf");
    else {
      const index = ids.indexOf(op.id);
      if (op.edge === "left" || op.edge === "up" ? index === 0 : index === ids.length - 1) {
        states.add("move of a leaf already at the edge");
      }
      const detached = mDetach(tree, op.id);
      const rest = detached?.rest ?? null;
      const direction: SplitDirection =
        op.edge === "left" || op.edge === "right" ? "horizontal" : "vertical";
      if (rest !== null && rest.kind === "split" && rest.direction === direction) {
        const children = mRowChildren(rest, direction);
        const count = children.length + 1;
        states.add(
          count <= ROW_LIMIT
            ? "move equalizes a row of at most 10"
            : "move splits in half when the row would exceed 10",
        );
        if (count === ROW_LIMIT) states.add("move equalizes a row of exactly 10");
        if (children.length > 2) states.add("move flattens a nested same-direction row");
      } else if (rest !== null && rest.kind === "leaf") {
        states.add("move splits in half when the remaining tree is one leaf");
      } else if (rest !== null) {
        states.add("move splits in half when the top direction differs");
      }
    }
    tree = mMove(tree, op.id, op.edge);
  }
  return [...states];
}

function hasCornerCandidate(tree: MNode, id: string, direction: LayoutDirection): boolean {
  const rects = mRects(tree);
  const current = rects[id];
  if (!current) return false;
  for (const [candidate, rect] of Object.entries(rects)) {
    if (candidate === id) continue;
    let side: boolean;
    let overlap: number;
    if (direction === "left") {
      side = rect.right <= current.left;
      overlap = Math.min(current.bottom, rect.bottom) - Math.max(current.top, rect.top);
    } else if (direction === "right") {
      side = rect.left >= current.right;
      overlap = Math.min(current.bottom, rect.bottom) - Math.max(current.top, rect.top);
    } else if (direction === "up") {
      side = rect.bottom <= current.top;
      overlap = Math.min(current.right, rect.right) - Math.max(current.left, rect.left);
    } else {
      side = rect.top >= current.bottom;
      overlap = Math.min(current.right, rect.right) - Math.max(current.left, rect.left);
    }
    if (side && overlap <= 0) return true;
  }
  return false;
}

function neighborStates(plan: Plan): string[] {
  const states = new Set<string>();
  let tree: MNode = mLeaf("w0");
  for (const op of plan.ops) {
    if (op.kind === "split") {
      tree = mSplit(tree, op.id, op.newId, op.direction);
      continue;
    }
    if (op.kind === "move") {
      tree = mMove(tree, op.id, op.edge);
      continue;
    }
    if (op.kind === "resize") {
      tree = mResize(tree, op.id, op.how).node;
      continue;
    }
    if (op.kind === "restore-value") {
      const restored = mRestore(op.value);
      if (restored !== null) tree = restored;
      continue;
    }
    if (op.kind !== "neighbor") continue;
    if (hasCornerCandidate(tree, op.id, op.direction))
      states.add("corner-touching candidate skipped");
    const result = mNeighbor(tree, op.id, op.direction);
    if (result === null) {
      states.add("no neighbor on that side");
      continue;
    }
    const candidates = neighborCandidates(tree, op.id, op.direction);
    const chosen = candidates.find((c) => c.id === result);
    if (!chosen) {
      states.add("neighbor found");
      continue;
    }
    const orderTie = candidates.some(
      (c) => c.id !== result && c.distance === chosen.distance && c.overlap === chosen.overlap,
    );
    const overlapTie = candidates.some(
      (c) =>
        c.id !== result &&
        c.distance === chosen.distance &&
        c.overlap < chosen.overlap &&
        c.index < chosen.index,
    );
    if (orderTie) states.add("neighbor tie broken by layout order");
    if (overlapTie) states.add("neighbor tie broken by larger overlap");
    if (!orderTie && !overlapTie) states.add("neighbor found");
  }
  return [...states];
}

function collectRawRatios(value: unknown, out: unknown[] = []): unknown[] {
  if (value === null || typeof value !== "object") return out;
  const raw = value as { kind?: unknown; ratio?: unknown; children?: unknown };
  if (raw.kind === "split") {
    out.push(raw.ratio);
    if (Array.isArray(raw.children)) for (const child of raw.children) collectRawRatios(child, out);
  }
  return out;
}

function collectRawIds(value: unknown, out: string[] = []): string[] {
  if (value === null || typeof value !== "object") return out;
  const raw = value as { kind?: unknown; id?: unknown; children?: unknown };
  if (raw.kind === "leaf" && typeof raw.id === "string") out.push(raw.id);
  if (raw.kind === "split" && Array.isArray(raw.children))
    for (const child of raw.children) collectRawIds(child, out);
  return out;
}

function restoreStates(plan: Plan): string[] {
  const states = new Set<string>();
  for (const op of plan.ops) {
    if (op.kind === "restore-roundtrip") {
      states.add("roundtrip returns the same tree");
      continue;
    }
    if (op.kind !== "restore-value") continue;
    if (mRestore(op.value) === null) {
      const raw = op.value as { kind?: unknown; direction?: unknown } | null;
      if (
        raw !== null &&
        typeof raw === "object" &&
        raw.kind === "split" &&
        raw.direction !== "vertical" &&
        raw.direction !== "horizontal"
      ) {
        states.add("invalid direction rejected");
        continue;
      }
      const ids = collectRawIds(op.value);
      states.add(
        ids.length > 0 && new Set(ids).size !== ids.length
          ? "duplicate ids rejected"
          : "malformed save rejected",
      );
      continue;
    }
    const ratios = collectRawRatios(op.value);
    if (ratios.some((r) => typeof r !== "number" || !Number.isFinite(r)))
      states.add("ratio missing or non-finite reads 0.5");
    if (
      ratios.some(
        (r) => typeof r === "number" && Number.isFinite(r) && (r < MIN_RATIO || r > MAX_RATIO),
      )
    ) {
      states.add("out-of-range ratio clamps");
    }
  }
  return [...states];
}

function invariantStates(plan: Plan): string[] {
  const states = new Set<string>();
  let tree: MNode = mLeaf("w0");
  let closed = false;
  for (const op of plan.ops) {
    if (op.kind === "split") tree = mSplit(tree, op.id, op.newId, op.direction);
    else if (op.kind === "close") {
      const next = mClose(tree, op.id);
      if (next !== null) {
        tree = next;
        closed = true;
      }
    } else if (op.kind === "resize") tree = mResize(tree, op.id, op.how).node;
    else if (op.kind === "move") tree = mMove(tree, op.id, op.edge);
    const ratios = mRatios(tree);
    if (ratios.some((r) => r <= MIN_RATIO + 1e-6)) states.add("ratio at the lower bound");
    if (ratios.some((r) => r >= MAX_RATIO - 1e-6)) states.add("ratio at the upper bound");
    const count = mIds(tree).length;
    if (count === 10) states.add("10 leaves");
    if (count >= 11) states.add("11 leaves");
    if (closed && count === 1) states.add("single leaf after closing");
  }
  return [...states];
}

// -- 5. Driver and observations -----------------------------------------------

/** 木のすべての分割の節の割合を、観測するデータとして取り出す。 */
function ratiosOfTree(node: LayoutNode): number[] {
  if (node.kind === "leaf") return [];
  return [node.ratio, ...ratiosOfTree(node.children[0]), ...ratiosOfTree(node.children[1])];
}

/** 各葉の矩形を、観測するデータとして取り出す。 */
function rectsOfTree(node: LayoutNode): Record<string, Rect> {
  const out: Record<string, Rect> = {};
  for (const [id, rect] of layoutRects(node)) {
    out[id] = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
  }
  return out;
}

type StepObservation = {
  index: number;
  kind: PlanOp["kind"];
  threw: boolean;
  error?: string;
  order?: string[];
  rects?: Record<string, Rect>;
  ratios?: number[];
  result?: unknown;
};

/** 計画の操作を実物の関数に通し、操作ごとに並び順・矩形・割合・戻り値を観測する。 */
function driver(plan: Plan, observe: (checkpoint: string, value: unknown) => void): void {
  let tree: LayoutNode = singleLayout("w0");
  for (const [index, op] of plan.ops.entries()) {
    try {
      let result: unknown = null;
      if (op.kind === "split") {
        tree = splitLeaf(tree, op.id, op.newId, op.direction);
      } else if (op.kind === "close") {
        const next = closeLeaf(tree, op.id);
        result = next === null ? "null" : "tree";
        if (next !== null) tree = next;
      } else if (op.kind === "resize") {
        const resized = resizeLeaf(tree, op.id, op.how);
        result = resized.changed;
        tree = resized.node;
      } else if (op.kind === "move") {
        tree = moveLeaf(tree, op.id, op.edge);
      } else if (op.kind === "neighbor") {
        result = neighborOf(tree, op.id, op.direction);
      } else if (op.kind === "restore-roundtrip") {
        const restored = restoreLayout(saveLayout(tree));
        result = restored === null ? "null" : "tree";
        if (restored !== null) tree = restored;
      } else {
        const restored = restoreLayout(op.value);
        result = restored;
        if (restored !== null) tree = restored;
      }
      observe("step", {
        index,
        kind: op.kind,
        threw: false,
        order: layoutIds(tree),
        rects: rectsOfTree(tree),
        ratios: ratiosOfTree(tree),
        result,
      });
    } catch (error) {
      observe("step", { index, kind: op.kind, threw: true, error: String(error) });
    }
  }
}

function stepValues(observations: ReadonlyArray<Observation>): StepObservation[] {
  const steps: StepObservation[] = [];
  for (const observation of observations) {
    if (observation.checkpoint === "step") steps.push(observation.value as StepObservation);
  }
  return steps;
}

// -- 6. Expected steps (the model applied to the plan) ------------------------

type ExpectedStep = {
  index: number;
  kind: PlanOp["kind"];
  order: string[];
  rects: Record<string, Rect>;
  ratios: number[];
  result: unknown;
};

/** 計画の操作をモデルの規則で進め、操作ごとの期待する並び順・矩形・割合・戻り値を返す。 */
function expectedSteps(plan: Plan): ExpectedStep[] {
  let tree: MNode = mLeaf("w0");
  const steps: ExpectedStep[] = [];
  for (const [index, op] of plan.ops.entries()) {
    let result: unknown = null;
    if (op.kind === "split") {
      tree = mSplit(tree, op.id, op.newId, op.direction);
    } else if (op.kind === "close") {
      const next = mClose(tree, op.id);
      result = next === null ? "null" : "tree";
      if (next !== null) tree = next;
    } else if (op.kind === "resize") {
      const resized = mResize(tree, op.id, op.how);
      result = resized.changed;
      tree = resized.node;
    } else if (op.kind === "move") {
      tree = mMove(tree, op.id, op.edge);
    } else if (op.kind === "neighbor") {
      result = mNeighbor(tree, op.id, op.direction);
    } else if (op.kind === "restore-roundtrip") {
      result = "tree";
    } else {
      const restored = mRestore(op.value);
      result = restored;
      if (restored !== null) tree = restored;
    }
    steps.push({
      index,
      kind: op.kind,
      order: mIds(tree),
      rects: mRects(tree),
      ratios: mRatios(tree),
      result,
    });
  }
  return steps;
}

// -- 7. Check helpers ---------------------------------------------------------

/** 浮動小数点の誤差だけが違う値を設計書どおりの値として比べるため、6 桁に丸める。 */
function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

function roundRect(rect: Rect): Rect {
  return {
    left: round6(rect.left),
    top: round6(rect.top),
    right: round6(rect.right),
    bottom: round6(rect.bottom),
  };
}

function roundRects(rects: Record<string, Rect>): Record<string, Rect> {
  const out: Record<string, Rect> = {};
  for (const [id, rect] of Object.entries(rects)) out[id] = roundRect(rect);
  return out;
}

function roundTree(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  const node = value as { kind?: unknown; ratio?: unknown; children?: unknown };
  if (node.kind === "split" && Array.isArray(node.children)) {
    return {
      ...(value as Record<string, unknown>),
      ratio: typeof node.ratio === "number" ? round6(node.ratio) : node.ratio,
      children: [roundTree(node.children[0]), roundTree(node.children[1])],
    };
  }
  return value;
}

function stateOf(step: StepObservation): { order: string[]; rects: Record<string, Rect> } {
  return { order: step.order ?? [], rects: roundRects(step.rects ?? {}) };
}

function expectedStateOf(step: ExpectedStep): { order: string[]; rects: Record<string, Rect> } {
  return { order: step.order, rects: roundRects(step.rects) };
}

function corruptStep(
  trace: ReadonlyArray<Observation>,
  index: number,
  change: (step: StepObservation) => StepObservation,
): ReadonlyArray<Observation> {
  return trace.map((observation) => {
    if (observation.checkpoint !== "step") return observation;
    const step = observation.value as StepObservation;
    return step.index === index ? { ...observation, value: change(step) } : observation;
  });
}

// -- 8. Checks ----------------------------------------------------------------

function checkSplit(
  _plan: Plan,
  observations: ReadonlyArray<Observation>,
  expected: ExpectedStep[],
): Verdict {
  for (const step of stepValues(observations)) {
    const exp = expected[step.index];
    if (!exp || exp.kind !== "split") continue;
    const checkpoint = `step ${step.index}`;
    if (step.threw) {
      return violation(checkpoint, `splitLeaf が例外を投げた: ${step.error}`, SPLIT_LAW, {
        actual: step.error,
        expected: "returns a tree",
      });
    }
    const verdict = differs(
      checkpoint,
      SPLIT_LAW,
      stateOf(step),
      expectedStateOf(exp),
      "分割のあとの並びと矩形が設計書の置き方と違う",
    );
    if (verdict) return verdict;
  }
  return pass;
}

function checkClose(
  _plan: Plan,
  observations: ReadonlyArray<Observation>,
  expected: ExpectedStep[],
): Verdict {
  for (const step of stepValues(observations)) {
    const exp = expected[step.index];
    if (!exp || exp.kind !== "close") continue;
    const checkpoint = `step ${step.index}`;
    if (step.threw) {
      return violation(checkpoint, `closeLeaf が例外を投げた: ${step.error}`, CLOSE_LAW, {
        actual: step.error,
        expected: "returns a tree or null",
      });
    }
    const verdict =
      differs(
        checkpoint,
        CLOSE_LAW,
        stateOf(step),
        expectedStateOf(exp),
        "閉じたあとの並びと矩形が設計書と違う",
      ) ?? null;
    if (verdict) return verdict;
    const resultVerdict = differs(
      checkpoint,
      CLOSE_LAW,
      step.result,
      exp.result,
      "閉じるの戻り値 (null か木か) が設計書と違う",
    );
    if (resultVerdict) return resultVerdict;
  }
  return pass;
}

function checkInvariants(
  _plan: Plan,
  observations: ReadonlyArray<Observation>,
  expected: ExpectedStep[],
): Verdict {
  for (const step of stepValues(observations)) {
    const exp = expected[step.index];
    if (!exp) continue;
    const checkpoint = `step ${step.index}`;
    if (step.threw) {
      return violation(checkpoint, `${step.kind} が例外を投げた: ${step.error}`, INVARIANT_LAW, {
        actual: step.error,
        expected: "returns a value",
      });
    }
    const order = step.order ?? [];
    const ratios = step.ratios ?? [];
    const rects = roundRects(step.rects ?? {});
    if (order.length < 1) {
      return violation(checkpoint, "分割ウィンドウが 1 つも無い", INVARIANT_LAW, {
        actual: order,
        expected: "at least one leaf",
      });
    }
    const count = differs(
      checkpoint,
      INVARIANT_LAW,
      order.length,
      exp.order.length,
      "葉の数が設計書の分割・閉じるの結果と違う",
    );
    if (count) return count;
    if (new Set(order).size !== order.length) {
      return violation(checkpoint, "分割ウィンドウの id が重複した", INVARIANT_LAW, {
        actual: order,
        expected: "unique ids",
      });
    }
    for (const ratio of ratios) {
      if (ratio < MIN_RATIO - 1e-6 || ratio > MAX_RATIO + 1e-6) {
        return violation(checkpoint, "分割の割合が 0.1〜0.9 の外に出た", INVARIANT_LAW, {
          actual: ratio,
          expected: "0.1..0.9",
        });
      }
    }
    const entries = Object.entries(rects);
    if (entries.length !== order.length) {
      return violation(checkpoint, "矩形の数が分割ウィンドウの数と違う", INVARIANT_LAW, {
        actual: entries.length,
        expected: order.length,
      });
    }
    let area = 0;
    for (const [id, rect] of entries) {
      if (
        rect.left < -1e-6 ||
        rect.top < -1e-6 ||
        rect.right > 1 + 1e-6 ||
        rect.bottom > 1 + 1e-6
      ) {
        return violation(checkpoint, `${id} の矩形が画面の外にある`, INVARIANT_LAW, {
          actual: rect,
          expected: "within 0..1",
        });
      }
      if (rect.right <= rect.left || rect.bottom <= rect.top) {
        return violation(checkpoint, `${id} の矩形の幅か高さが 0 以下になった`, INVARIANT_LAW, {
          actual: rect,
          expected: "positive area",
        });
      }
      area += (rect.right - rect.left) * (rect.bottom - rect.top);
    }
    for (let i = 0; i < entries.length; i += 1) {
      for (let j = i + 1; j < entries.length; j += 1) {
        const [aId, a] = entries[i]!;
        const [bId, b] = entries[j]!;
        const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (overlapX > 1e-6 && overlapY > 1e-6) {
          return violation(checkpoint, `${aId} と ${bId} の矩形が重なった`, INVARIANT_LAW, {
            actual: { aId, a, bId, b },
            expected: "disjoint",
          });
        }
      }
    }
    if (Math.abs(area - 1) > 1e-6) {
      return violation(checkpoint, "矩形が画面全体を覆っていない", INVARIANT_LAW, {
        actual: area,
        expected: 1,
      });
    }
  }
  return pass;
}

function checkResize(
  _plan: Plan,
  observations: ReadonlyArray<Observation>,
  expected: ExpectedStep[],
): Verdict {
  for (const step of stepValues(observations)) {
    const exp = expected[step.index];
    if (!exp || exp.kind !== "resize") continue;
    const checkpoint = `step ${step.index}`;
    if (step.threw) {
      return violation(checkpoint, `resizeLeaf が例外を投げた: ${step.error}`, RESIZE_LAW, {
        actual: step.error,
        expected: "returns { node, changed }",
      });
    }
    const verdict = differs(
      checkpoint,
      RESIZE_LAW,
      stateOf(step),
      expectedStateOf(exp),
      "リサイズのあとの並びと矩形が設計書と違う",
    );
    if (verdict) return verdict;
    const changed = differs(
      checkpoint,
      RESIZE_LAW,
      step.result,
      exp.result,
      "リサイズの changed が設計書と違う",
    );
    if (changed) return changed;
  }
  return pass;
}

function checkMove(
  _plan: Plan,
  observations: ReadonlyArray<Observation>,
  expected: ExpectedStep[],
): Verdict {
  for (const step of stepValues(observations)) {
    const exp = expected[step.index];
    if (!exp || exp.kind !== "move") continue;
    const checkpoint = `step ${step.index}`;
    if (step.threw) {
      return violation(checkpoint, `moveLeaf が例外を投げた: ${step.error}`, MOVE_LAW, {
        actual: step.error,
        expected: "returns a tree",
      });
    }
    const verdict = differs(
      checkpoint,
      MOVE_LAW,
      stateOf(step),
      expectedStateOf(exp),
      "端へ移したあとの並びと矩形が設計書と違う",
    );
    if (verdict) return verdict;
  }
  return pass;
}

function checkNeighbor(
  _plan: Plan,
  observations: ReadonlyArray<Observation>,
  expected: ExpectedStep[],
): Verdict {
  for (const step of stepValues(observations)) {
    const exp = expected[step.index];
    if (!exp || exp.kind !== "neighbor") continue;
    const checkpoint = `step ${step.index}`;
    if (step.threw) {
      return violation(checkpoint, `neighborOf が例外を投げた: ${step.error}`, NEIGHBOR_LAW, {
        actual: step.error,
        expected: "returns an id or null",
      });
    }
    const verdict = differs(
      checkpoint,
      NEIGHBOR_LAW,
      step.result,
      exp.result,
      "隣に選んだ分割ウィンドウが設計書と違う",
    );
    if (verdict) return verdict;
  }
  return pass;
}

function checkRestore(
  _plan: Plan,
  observations: ReadonlyArray<Observation>,
  expected: ExpectedStep[],
): Verdict {
  for (const step of stepValues(observations)) {
    const exp = expected[step.index];
    if (!exp || (exp.kind !== "restore-roundtrip" && exp.kind !== "restore-value")) continue;
    const checkpoint = `step ${step.index}`;
    if (step.threw) {
      return violation(checkpoint, `restoreLayout が例外を投げた: ${step.error}`, RESTORE_LAW, {
        actual: step.error,
        expected: "returns a tree or null",
      });
    }
    const verdict = differs(
      checkpoint,
      RESTORE_LAW,
      roundTree(step.result),
      roundTree(exp.result),
      "復元した木が設計書と違う",
    );
    if (verdict) return verdict;
    if (exp.kind === "restore-roundtrip") {
      const stateVerdict = differs(
        checkpoint,
        RESTORE_LAW,
        stateOf(step),
        expectedStateOf(exp),
        "保存して戻したあとの並びと矩形が元の木と違う",
      );
      if (stateVerdict) return stateVerdict;
    }
  }
  return pass;
}

function checkNoThrow(
  _plan: Plan,
  observations: ReadonlyArray<Observation>,
  expected: number,
): Verdict {
  const steps = stepValues(observations);
  if (steps.length !== expected) {
    return violation(
      "steps",
      `観測した操作の数 ${steps.length} が計画の ${expected} と違う`,
      NO_THROW_LAW,
      {
        actual: steps.length,
        expected,
      },
    );
  }
  for (const step of steps) {
    if (step.threw) {
      return violation(
        `step ${step.index}`,
        `${step.kind} が例外を投げた: ${step.error}`,
        NO_THROW_LAW,
        {
          actual: step.error,
          expected: "returns a value",
        },
      );
    }
  }
  return pass;
}

// -- 9. Properties ------------------------------------------------------------

const FIXED_SEED = 20261227;

// 1. 分割: 新しい葉の置き方と、ほかの葉の矩形が変わらないこと。
oracleProperty({
  id: "window-layout-split",
  law: {
    statement:
      "どの分割の木と既存の葉 a と新しい id b と向きについても、splitLeaf は b を a の下 (vertical) か左 (horizontal) に割合 0.5 で置き、ほかの葉の矩形を変えない。",
    authority: SPLIT_AUTHORITY,
    limits: LIMIT_LEGAL_INPUT,
  },
  owns: ["src/front/buffer/window-layout.ts#splitLeaf"],
  histories: {
    arbitrary: splitHistoryArb,
    runs: 100,
    fixedSeeds: [FIXED_SEED],
    states: ["split the first leaf", "split a nested leaf", "split horizontal", "split vertical"],
    constructed: [
      {
        name: "split horizontal at the first leaf",
        enters: ["split the first leaf", "split horizontal"],
        build: (generated: SplitHistory): SplitHistory => ({
          splits: [{ target: 0, direction: "horizontal" }, ...generated.splits.slice(1)],
        }),
      },
      {
        name: "split a nested leaf horizontally",
        enters: ["split a nested leaf", "split horizontal"],
        build: (generated: SplitHistory): SplitHistory => ({
          splits: [
            { target: 0, direction: "vertical" },
            { target: 1, direction: "horizontal" },
            ...generated.splits.slice(2),
          ],
        }),
      },
      {
        name: "split vertically",
        enters: ["split vertical"],
        build: (generated: SplitHistory): SplitHistory => ({
          splits: [{ target: 0, direction: "vertical" }, ...generated.splits.slice(1)],
        }),
      },
    ],
  },
  resolve: resolveSplitHistory,
  reached: splitStates,
  model: expectedSteps,
  driver,
  check: checkSplit,
  calibrations: [
    {
      name: "new leaf placed on the wrong side",
      law: SPLIT_LAW,
      history: { constructed: "split horizontal at the first leaf" },
      corrupt: (trace) =>
        corruptStep(trace, 0, (step) => ({ ...step, order: [...(step.order ?? [])].reverse() })),
    },
  ],
});

// 2. 閉じる: 葉が外れ、親の分割が残った兄弟に置き換わること。
oracleProperty({
  id: "window-layout-close",
  law: {
    statement:
      "2 つ以上の葉があるどの分割の木でどの葉を閉じても、closeLeaf はその葉を外し、親の分割の節を残った兄弟の木に置き換え、残りの葉の並び順を変えない。葉が 1 つだけのときは null を返す。",
    authority: CLOSE_AUTHORITY,
    limits: LIMIT_LEGAL_INPUT,
  },
  owns: ["src/front/buffer/window-layout.ts#closeLeaf"],
  histories: {
    arbitrary: closeHistoryArb,
    runs: 80,
    fixedSeeds: [FIXED_SEED],
    states: [
      "close with a leaf sibling",
      "close with a subtree sibling",
      "close a nested leaf",
      "close the last leaf",
    ],
    constructed: [
      {
        name: "close the last leaf",
        enters: ["close the last leaf"],
        build: (generated: CloseHistory): CloseHistory => ({
          splits: [],
          closes: [0, ...generated.closes.slice(0, 5)],
        }),
      },
      {
        name: "close with a leaf sibling",
        enters: ["close with a leaf sibling"],
        build: (generated: CloseHistory): CloseHistory => ({
          splits: [{ target: 0, direction: "vertical" }],
          closes: [0, ...generated.closes.slice(0, 5)],
        }),
      },
      {
        name: "close with a subtree sibling",
        enters: ["close with a subtree sibling"],
        build: (generated: CloseHistory): CloseHistory => ({
          splits: [
            { target: 0, direction: "vertical" },
            { target: 1, direction: "horizontal" },
          ],
          closes: [0, ...generated.closes.slice(0, 5)],
        }),
      },
      {
        name: "close a nested leaf",
        enters: ["close a nested leaf", "close with a leaf sibling"],
        build: (generated: CloseHistory): CloseHistory => ({
          splits: [
            { target: 0, direction: "vertical" },
            { target: 1, direction: "horizontal" },
          ],
          closes: [1, ...generated.closes.slice(0, 5)],
        }),
      },
    ],
  },
  resolve: resolveCloseHistory,
  reached: closeStates,
  model: expectedSteps,
  driver,
  check: checkClose,
  calibrations: [
    {
      name: "closed leaf left in the layout",
      law: CLOSE_LAW,
      history: { constructed: "close with a leaf sibling" },
      corrupt: (trace) =>
        corruptStep(trace, 1, (step) => ({ ...step, order: [...(step.order ?? []), "ghost"] })),
    },
  ],
});

// 3. 不変条件: どの操作のあとも木と矩形が満たす約束。
oracleProperty({
  id: "window-layout-invariants",
  law: {
    statement:
      "どの操作列 (分割・閉じる・リサイズ・移動) のあとも、分割の木は 1 つ以上の葉を持ち、id は重複せず、各分割の節の割合は 0.1 以上 0.9 以下で、葉の矩形は重ならず画面全体を覆う。",
    authority: INVARIANT_AUTHORITY,
    limits:
      "フォーカスの移動と画面の移動は木を変えないので文法に含めない。同じ画面を 2 つの分割ウィンドウに開かない約束はコントローラの責務で、ここでは確かめない。",
  },
  owns: [
    "src/front/buffer/window-layout.ts#layoutRects",
    "src/front/buffer/window-layout.ts#layoutIds",
    "src/front/buffer/window-layout.ts#singleLayout",
  ],
  work: { ratio: 1 },
  histories: {
    arbitrary: opHistoryArb,
    runs: 60,
    fixedSeeds: [FIXED_SEED],
    states: [
      "ratio at the lower bound",
      "ratio at the upper bound",
      "10 leaves",
      "11 leaves",
      "single leaf after closing",
    ],
    constructed: [
      {
        name: "ratio at the lower bound",
        enters: ["ratio at the lower bound"],
        build: (generated: OpHistory): OpHistory => ({
          ops: [
            { kind: "split", target: 0, direction: "horizontal" },
            ...Array.from({ length: 8 }, (): OpSpec => ({
              kind: "resize",
              target: 0,
              how: "narrow",
            })),
            ...generated.ops.slice(0, 3),
          ],
        }),
      },
      {
        name: "ratio at the upper bound",
        enters: ["ratio at the upper bound"],
        build: (generated: OpHistory): OpHistory => ({
          ops: [
            { kind: "split", target: 0, direction: "horizontal" },
            ...Array.from({ length: 8 }, (): OpSpec => ({
              kind: "resize",
              target: 0,
              how: "widen",
            })),
            ...generated.ops.slice(0, 3),
          ],
        }),
      },
      {
        name: "10 leaves",
        enters: ["10 leaves"],
        build: (generated: OpHistory): OpHistory => ({
          ops: [
            ...Array.from({ length: 9 }, (): OpSpec => ({
              kind: "split",
              target: 0,
              direction: "horizontal",
            })),
            ...generated.ops.slice(0, 3),
          ],
        }),
      },
      {
        name: "11 leaves",
        enters: ["11 leaves"],
        build: (generated: OpHistory): OpHistory => ({
          ops: [
            ...Array.from({ length: 10 }, (): OpSpec => ({
              kind: "split",
              target: 0,
              direction: "horizontal",
            })),
            ...generated.ops.slice(0, 2),
          ],
        }),
      },
      {
        name: "single leaf after closing",
        enters: ["single leaf after closing"],
        build: (generated: OpHistory): OpHistory => ({
          ops: [
            { kind: "split", target: 0, direction: "vertical" },
            { kind: "close", target: 0 },
            { kind: "close", target: 0 },
            ...generated.ops.slice(0, 9),
          ],
        }),
      },
    ],
  },
  resolve: resolveOpHistory,
  reached: invariantStates,
  model: expectedSteps,
  driver,
  check: checkInvariants,
  calibrations: [
    {
      name: "ratio pushed past the upper bound",
      law: INVARIANT_LAW,
      history: { constructed: "ratio at the lower bound" },
      corrupt: (trace) =>
        corruptStep(trace, 8, (step) => ({ ...step, ratios: [...(step.ratios ?? []), 0.95] })),
    },
  ],
});

// 4. リサイズ: 一番近い向きの合う分割の節だけを 0.05 変えること。
oracleProperty({
  id: "window-layout-resize",
  law: {
    statement:
      "どの分割の木・葉・向きのキーでも、resizeLeaf は葉から上へたどって最初に見つかる同じ向きの分割の節だけの割合を 0.05 変える。葉が前の子 (左か上) なら広げるキーで +、後ろの子なら − で、向きが合う節が無いときや変えると 0.1 を下回る・0.9 を超えるときは木を変えず changed を false にする。",
    authority: RESIZE_AUTHORITY,
    limits:
      "右のウィンドウの幅は別の部品なので確かめない。キーの割り当てとリサイズモードの出入りはコントローラの責務。0.05 の足し引きで生じる浮動小数点の誤差 (1e-14 未満) は許し、0.1 / 0.9 に収める。",
  },
  owns: [
    "src/front/buffer/window-layout.ts#resizeLeaf",
    "src/front/buffer/window-layout.ts#leafPath",
    "src/front/buffer/window-layout.ts#replaceRatioAt",
  ],
  histories: {
    arbitrary: resizeHistoryArb,
    runs: 100,
    fixedSeeds: [FIXED_SEED],
    states: [
      "resize changes the nearest matching split",
      "resize reaches exactly the lower bound",
      "resize reaches exactly the upper bound",
      "resize stops at the lower bound",
      "resize stops at the upper bound",
      "resize with no matching axis",
      "resize adjusts a nested split",
    ],
    constructed: [
      {
        name: "resize stops at the upper bound",
        enters: ["resize stops at the upper bound"],
        build: (generated: ResizeHistory): ResizeHistory => ({
          setup: [{ kind: "split", target: 0, direction: "horizontal" }],
          resizes: [
            ...Array.from({ length: 9 }, (): ResizeSpec => ({ target: 0, how: "widen" })),
            ...generated.resizes.slice(0, 1),
          ],
        }),
      },
      {
        name: "resize stops at the lower bound",
        enters: ["resize stops at the lower bound"],
        build: (generated: ResizeHistory): ResizeHistory => ({
          setup: [{ kind: "split", target: 0, direction: "horizontal" }],
          resizes: [
            ...Array.from({ length: 9 }, (): ResizeSpec => ({ target: 0, how: "narrow" })),
            ...generated.resizes.slice(0, 1),
          ],
        }),
      },
      {
        name: "resize reaches exactly the upper bound",
        enters: ["resize reaches exactly the upper bound"],
        build: (generated: ResizeHistory): ResizeHistory => ({
          setup: [{ kind: "split", target: 0, direction: "horizontal" }],
          resizes: [
            ...Array.from({ length: 8 }, (): ResizeSpec => ({ target: 0, how: "widen" })),
            ...generated.resizes.slice(0, 2),
          ],
        }),
      },
      {
        name: "resize reaches exactly the lower bound",
        enters: ["resize reaches exactly the lower bound"],
        build: (generated: ResizeHistory): ResizeHistory => ({
          setup: [{ kind: "split", target: 0, direction: "horizontal" }],
          resizes: [
            ...Array.from({ length: 8 }, (): ResizeSpec => ({ target: 0, how: "narrow" })),
            ...generated.resizes.slice(0, 2),
          ],
        }),
      },
      {
        name: "resize with no matching axis",
        enters: ["resize with no matching axis"],
        build: (generated: ResizeHistory): ResizeHistory => ({
          setup: [{ kind: "split", target: 0, direction: "vertical" }],
          resizes: [{ target: 0, how: "widen" }, ...generated.resizes.slice(0, 9)],
        }),
      },
      {
        name: "resize adjusts a nested split",
        enters: ["resize adjusts a nested split", "resize changes the nearest matching split"],
        build: (generated: ResizeHistory): ResizeHistory => ({
          setup: [
            { kind: "split", target: 0, direction: "horizontal" },
            { kind: "split", target: 1, direction: "vertical" },
          ],
          resizes: [{ target: 1, how: "taller" }, ...generated.resizes.slice(0, 9)],
        }),
      },
      {
        name: "resize stops at the upper bound from a restored ratio",
        enters: ["resize stops at the upper bound"],
        build: (generated: ResizeHistory): ResizeHistory => ({
          setup: [
            {
              kind: "restore",
              value: {
                kind: "split",
                direction: "horizontal",
                ratio: 0.850000001,
                children: [
                  { kind: "leaf", id: "a" },
                  { kind: "leaf", id: "b" },
                ],
              },
            },
          ],
          resizes: [{ target: 0, how: "widen" }, ...generated.resizes.slice(0, 9)],
        }),
      },
      {
        name: "resize stops at the lower bound from a restored ratio",
        enters: ["resize stops at the lower bound"],
        build: (generated: ResizeHistory): ResizeHistory => ({
          setup: [
            {
              kind: "restore",
              value: {
                kind: "split",
                direction: "horizontal",
                ratio: 0.1499999999,
                children: [
                  { kind: "leaf", id: "a" },
                  { kind: "leaf", id: "b" },
                ],
              },
            },
          ],
          resizes: [{ target: 0, how: "narrow" }, ...generated.resizes.slice(0, 9)],
        }),
      },
      {
        name: "resize reaches the lower bound from a ratio at the tolerance edge",
        enters: ["resize reaches exactly the lower bound"],
        build: (generated: ResizeHistory): ResizeHistory => ({
          setup: [
            {
              kind: "restore",
              value: {
                kind: "split",
                direction: "horizontal",
                ratio: 0.14999999999999,
                children: [
                  { kind: "leaf", id: "a" },
                  { kind: "leaf", id: "b" },
                ],
              },
            },
          ],
          resizes: [{ target: 0, how: "narrow" }, ...generated.resizes.slice(0, 9)],
        }),
      },
      {
        name: "resize reaches the upper bound from a ratio at the tolerance edge",
        enters: ["resize reaches exactly the upper bound"],
        build: (generated: ResizeHistory): ResizeHistory => ({
          setup: [
            {
              kind: "restore",
              value: {
                kind: "split",
                direction: "horizontal",
                ratio: 0.85000000000001,
                children: [
                  { kind: "leaf", id: "a" },
                  { kind: "leaf", id: "b" },
                ],
              },
            },
          ],
          resizes: [{ target: 0, how: "widen" }, ...generated.resizes.slice(0, 9)],
        }),
      },
    ],
  },
  resolve: resolveResizeHistory,
  reached: resizeStates,
  model: expectedSteps,
  driver,
  check: checkResize,
  calibrations: [
    {
      name: "changed reported false when the ratio moved",
      law: RESIZE_LAW,
      history: { constructed: "resize reaches exactly the upper bound" },
      corrupt: (trace) => corruptStep(trace, 8, (step) => ({ ...step, result: !step.result })),
    },
  ],
});

// 5. 端への移動: 外して端に足し、同じ向きの行を等分するか半分ずつにすること。
oracleProperty({
  id: "window-layout-move",
  law: {
    statement:
      "2 つ以上の葉があるどの分割の木でどの葉をどの端へ移しても、moveLeaf は葉を外し、残った木の一番上の分割の向きが移す向きと同じで、同じ向きの節を平らに並べた子の数が 10 個以下なら、葉を端に足して行 (列) を等分する (1/n, 1/(n-1), …)。向きが違う・残りが 1 つの葉・11 個以上のときは、移した葉と残りの木を半分ずつに分ける。ほかの向きの節の割合は変えず、移した葉は画面いっぱいの高さ (左右) か幅 (上下) になる。",
    authority: MOVE_AUTHORITY,
    limits:
      "フォーカスと各分割ウィンドウの状態は移さないので確かめない。葉が 1 つだけの木への移動は何もしない (文法では 1 つの木への移動も作る)。存在しない id は文法で作らない。",
  },
  owns: [
    "src/front/buffer/window-layout.ts#moveLeaf",
    "src/front/buffer/window-layout.ts#detachLeaf",
    "src/front/buffer/window-layout.ts#flattenSame",
    "src/front/buffer/window-layout.ts#equalRow",
  ],
  histories: {
    arbitrary: moveHistoryArb,
    runs: 80,
    fixedSeeds: [FIXED_SEED],
    states: [
      "move equalizes a row of at most 10",
      "move equalizes a row of exactly 10",
      "move flattens a nested same-direction row",
      "move splits in half when the row would exceed 10",
      "move splits in half when the top direction differs",
      "move splits in half when the remaining tree is one leaf",
      "move of a leaf already at the edge",
      "move on a single leaf",
    ],
    constructed: [
      {
        name: "move equalizes a row",
        enters: ["move equalizes a row of at most 10"],
        build: (generated: MoveHistory): MoveHistory => ({
          setup: [
            { kind: "split", target: 0, direction: "horizontal" },
            { kind: "split", target: 0, direction: "horizontal" },
          ],
          moves: [{ target: 1, edge: "right" }, ...generated.moves.slice(0, 5)],
        }),
      },
      {
        name: "move flattens a nested same-direction row",
        enters: ["move flattens a nested same-direction row", "move equalizes a row of at most 10"],
        build: (generated: MoveHistory): MoveHistory => ({
          setup: [
            { kind: "split", target: 0, direction: "horizontal" },
            { kind: "split", target: 1, direction: "horizontal" },
            { kind: "split", target: 2, direction: "horizontal" },
          ],
          moves: [{ target: 0, edge: "right" }, ...generated.moves.slice(0, 5)],
        }),
      },
      {
        name: "move splits in half when the row would exceed 10",
        enters: ["move splits in half when the row would exceed 10"],
        build: (generated: MoveHistory): MoveHistory => ({
          setup: Array.from({ length: 10 }, (): SetupSpec => ({
            kind: "split",
            target: 0,
            direction: "horizontal",
          })),
          moves: [{ target: 0, edge: "right" }, ...generated.moves.slice(0, 5)],
        }),
      },
      {
        name: "move splits in half when the top direction differs",
        enters: ["move splits in half when the top direction differs"],
        build: (generated: MoveHistory): MoveHistory => ({
          setup: [
            { kind: "split", target: 0, direction: "vertical" },
            { kind: "split", target: 1, direction: "horizontal" },
          ],
          moves: [{ target: 0, edge: "up" }, ...generated.moves.slice(0, 5)],
        }),
      },
      {
        name: "move splits in half when the remaining tree is one leaf",
        enters: [
          "move splits in half when the remaining tree is one leaf",
          "move of a leaf already at the edge",
        ],
        build: (generated: MoveHistory): MoveHistory => ({
          setup: [{ kind: "split", target: 0, direction: "horizontal" }],
          moves: [{ target: 0, edge: "left" }, ...generated.moves.slice(0, 5)],
        }),
      },
      {
        name: "move on a single leaf",
        enters: ["move on a single leaf"],
        build: (generated: MoveHistory): MoveHistory => ({
          setup: [],
          moves: [{ target: 0, edge: "up" }, ...generated.moves.slice(0, 5)],
        }),
      },
      {
        name: "move equalizes a row of exactly 10",
        enters: ["move equalizes a row of exactly 10"],
        build: (generated: MoveHistory): MoveHistory => ({
          setup: Array.from({ length: 9 }, (): SetupSpec => ({
            kind: "split",
            target: 0,
            direction: "horizontal",
          })),
          moves: [{ target: 0, edge: "right" }, ...generated.moves.slice(0, 5)],
        }),
      },
    ],
  },
  resolve: resolveMoveHistory,
  reached: moveStates,
  model: expectedSteps,
  driver,
  check: checkMove,
  calibrations: [
    {
      name: "equalized row left in a different order",
      law: MOVE_LAW,
      history: { constructed: "move equalizes a row" },
      corrupt: (trace) =>
        corruptStep(trace, 2, (step) => ({ ...step, order: [...(step.order ?? [])].reverse() })),
    },
  ],
});

// 6. 隣: 向きの側で重なる候補を近さ・重なり・並び順で選ぶこと。
oracleProperty({
  id: "window-layout-neighbor",
  law: {
    statement:
      "どの分割の木・葉・向きでも、neighborOf は移る向きの側にあって範囲が重なるウィンドウだけを候補にし、向かい合う端の距離がいちばん小さいもの、同じなら重なりが大きいもの、それも同じなら並び順で先のものを返し、候補が無ければ null を返す。",
    authority: NEIGHBOR_AUTHORITY,
    limits:
      "フォーカスの移り先のうち、横のファイル・左のツリー・右のウィンドウへの移動はコントローラの責務なので確かめない。端がちょうど接するウィンドウは重なりが 0 なので候補にしない。",
  },
  owns: ["src/front/buffer/window-layout.ts#neighborOf"],
  work: { ratio: 1 },
  histories: {
    arbitrary: neighborHistoryArb,
    runs: 80,
    fixedSeeds: [FIXED_SEED],
    states: [
      "neighbor found",
      "no neighbor on that side",
      "neighbor tie broken by layout order",
      "neighbor tie broken by larger overlap",
      "corner-touching candidate skipped",
    ],
    constructed: [
      {
        name: "no neighbor on that side",
        enters: ["no neighbor on that side"],
        build: (generated: NeighborHistory): NeighborHistory => ({
          setup: [{ kind: "split", target: 0, direction: "horizontal" }],
          queries: [{ target: 0, direction: "left" }, ...generated.queries.slice(0, 5)],
        }),
      },
      {
        name: "neighbor on the right of a split",
        enters: ["neighbor found"],
        build: (generated: NeighborHistory): NeighborHistory => ({
          setup: [{ kind: "split", target: 0, direction: "vertical" }],
          queries: [{ target: 0, direction: "down" }, ...generated.queries.slice(0, 5)],
        }),
      },
      {
        name: "tie broken by layout order",
        enters: ["neighbor tie broken by layout order"],
        build: (generated: NeighborHistory): NeighborHistory => ({
          setup: [
            { kind: "split", target: 0, direction: "horizontal" },
            { kind: "split", target: 1, direction: "vertical" },
          ],
          queries: [{ target: 0, direction: "right" }, ...generated.queries.slice(0, 5)],
        }),
      },
      {
        name: "tie broken by larger overlap",
        enters: ["neighbor tie broken by larger overlap"],
        build: (generated: NeighborHistory): NeighborHistory => ({
          setup: [
            { kind: "split", target: 0, direction: "vertical" },
            { kind: "split", target: 1, direction: "horizontal" },
            { kind: "resize", target: 1, how: "narrow" },
          ],
          queries: [{ target: 0, direction: "down" }, ...generated.queries.slice(0, 5)],
        }),
      },
      {
        name: "tie on the right broken by larger overlap",
        enters: ["neighbor tie broken by larger overlap"],
        build: (generated: NeighborHistory): NeighborHistory => ({
          setup: [
            { kind: "split", target: 0, direction: "horizontal" },
            { kind: "split", target: 1, direction: "vertical" },
            { kind: "resize", target: 1, how: "shorter" },
          ],
          queries: [{ target: 0, direction: "right" }, ...generated.queries.slice(0, 5)],
        }),
      },
      {
        name: "tie on the left broken by larger overlap",
        enters: ["neighbor tie broken by larger overlap"],
        build: (generated: NeighborHistory): NeighborHistory => ({
          setup: [
            { kind: "split", target: 0, direction: "horizontal" },
            { kind: "split", target: 0, direction: "vertical" },
            { kind: "resize", target: 1, how: "taller" },
          ],
          queries: [{ target: 2, direction: "left" }, ...generated.queries.slice(0, 5)],
        }),
      },
      {
        name: "tie on the up side broken by larger overlap",
        enters: ["neighbor tie broken by larger overlap"],
        build: (generated: NeighborHistory): NeighborHistory => ({
          setup: [
            { kind: "split", target: 0, direction: "vertical" },
            { kind: "split", target: 0, direction: "horizontal" },
            { kind: "resize", target: 1, how: "widen" },
          ],
          queries: [{ target: 2, direction: "up" }, ...generated.queries.slice(0, 5)],
        }),
      },
      {
        name: "corner-touching candidate skipped",
        enters: ["corner-touching candidate skipped"],
        build: (generated: NeighborHistory): NeighborHistory => ({
          setup: [
            { kind: "split", target: 0, direction: "horizontal" },
            { kind: "split", target: 1, direction: "vertical" },
            { kind: "split", target: 0, direction: "vertical" },
          ],
          queries: [{ target: 0, direction: "down" }, ...generated.queries.slice(0, 5)],
        }),
      },
    ],
  },
  resolve: resolveNeighborHistory,
  reached: neighborStates,
  model: expectedSteps,
  driver,
  check: checkNeighbor,
  calibrations: [
    {
      name: "tie resolved to a window that is not there",
      law: NEIGHBOR_LAW,
      history: { constructed: "tie broken by layout order" },
      corrupt: (trace) => corruptStep(trace, 2, (step) => ({ ...step, result: "not-a-window" })),
    },
  ],
});

// 7. 保存と復元: 同じ木に戻り、壊れた保存は null で、割合を直すこと。
oracleProperty({
  id: "window-layout-restore",
  law: {
    statement:
      "どの分割の木でも restoreLayout(saveLayout(tree)) は同じ木に戻る。割合が無いか有限でない数値は 0.5、0.1〜0.9 の外の数値は近い端に収める。形の壊れた保存 (オブジェクトでない、id が空文字でない文字列でない葉、不正な向き、子が 2 つでない、id の重複) は null を返す。",
    authority: RESTORE_AUTHORITY,
    limits:
      "sessionStorage への保存そのものと、フォーカスの復元は確かめない。保存の形は木だけで、他の項目は文法で作らない。",
  },
  owns: [
    "src/front/buffer/window-layout.ts#saveLayout",
    "src/front/buffer/window-layout.ts#restoreLayout",
    "src/front/buffer/window-layout.ts#restoreRatio",
  ],
  histories: {
    arbitrary: restoreHistoryArb,
    runs: 80,
    fixedSeeds: [FIXED_SEED],
    states: [
      "roundtrip returns the same tree",
      "ratio missing or non-finite reads 0.5",
      "out-of-range ratio clamps",
      "malformed save rejected",
      "duplicate ids rejected",
      "invalid direction rejected",
    ],
    constructed: [
      {
        name: "duplicate ids rejected",
        enters: ["duplicate ids rejected"],
        build: (generated: RestoreHistory): RestoreHistory => ({
          splits: [],
          checks: [
            {
              kind: "value",
              value: {
                kind: "split",
                direction: "horizontal",
                ratio: 0.5,
                children: [
                  { kind: "leaf", id: "a" },
                  { kind: "leaf", id: "a" },
                ],
              },
            },
            ...generated.checks.slice(0, 4),
          ],
        }),
      },
      {
        name: "out-of-range ratio clamps",
        enters: ["out-of-range ratio clamps"],
        build: (generated: RestoreHistory): RestoreHistory => ({
          splits: [],
          checks: [
            {
              kind: "value",
              value: {
                kind: "split",
                direction: "vertical",
                ratio: 5,
                children: [
                  { kind: "leaf", id: "a" },
                  { kind: "leaf", id: "b" },
                ],
              },
            },
            ...generated.checks.slice(0, 4),
          ],
        }),
      },
      {
        name: "ratio missing or non-finite reads 0.5",
        enters: ["ratio missing or non-finite reads 0.5"],
        build: (generated: RestoreHistory): RestoreHistory => ({
          splits: [],
          checks: [
            {
              kind: "value",
              value: {
                kind: "split",
                direction: "vertical",
                ratio: Number.NaN,
                children: [
                  { kind: "leaf", id: "a" },
                  { kind: "leaf", id: "b" },
                ],
              },
            },
            ...generated.checks.slice(0, 4),
          ],
        }),
      },
      {
        name: "malformed save rejected",
        enters: ["malformed save rejected"],
        build: (generated: RestoreHistory): RestoreHistory => ({
          splits: [],
          checks: [
            { kind: "value", value: { kind: "leaf", id: "" } },
            ...generated.checks.slice(0, 4),
          ],
        }),
      },
      {
        name: "roundtrip returns the same tree",
        enters: ["roundtrip returns the same tree"],
        build: (generated: RestoreHistory): RestoreHistory => ({
          splits: [
            { target: 0, direction: "vertical" },
            { target: 1, direction: "horizontal" },
          ],
          checks: [{ kind: "roundtrip" }, ...generated.checks.slice(0, 4)],
        }),
      },
      {
        name: "invalid direction rejected",
        enters: ["invalid direction rejected"],
        build: (generated: RestoreHistory): RestoreHistory => ({
          splits: [],
          checks: [
            {
              kind: "value",
              value: {
                kind: "split",
                direction: "diagonal",
                ratio: 0.5,
                children: [
                  { kind: "leaf", id: "a" },
                  { kind: "leaf", id: "b" },
                ],
              },
            },
            ...generated.checks.slice(0, 4),
          ],
        }),
      },
    ],
  },
  resolve: resolveRestoreHistory,
  reached: restoreStates,
  model: expectedSteps,
  driver,
  check: checkRestore,
  calibrations: [
    {
      name: "clamped ratio left at the middle",
      law: RESTORE_LAW,
      history: { constructed: "out-of-range ratio clamps" },
      corrupt: (trace) =>
        corruptStep(trace, 0, (step) => ({
          ...step,
          result: { ...(step.result as Record<string, unknown>), ratio: 0.5 },
        })),
    },
  ],
});

// 8. 例外を投げない: 正当な入力への操作は値を返すこと。
oracleProperty({
  id: "window-layout-no-throw",
  law: {
    statement:
      "どの正当な分割の木と既存の葉への操作でも、splitLeaf・closeLeaf・resizeLeaf・moveLeaf・neighborOf・saveLayout・restoreLayout・layoutIds・layoutRects は例外を投げずに値を返す (葉が 1 つだけの木を閉じるときは null、restoreLayout はどんな値でも null か木)。",
    authority: NO_THROW_AUTHORITY,
    limits: LIMIT_LEGAL_INPUT,
  },
  owns: ["src/front/buffer/window-layout.ts"],
  histories: {
    arbitrary: noThrowHistoryArb,
    runs: 30,
    fixedSeeds: [FIXED_SEED],
    fixed: [
      {
        name: "one of each operation",
        history: {
          ops: [
            { kind: "split", target: 0, direction: "vertical" },
            { kind: "split", target: 1, direction: "horizontal" },
            { kind: "resize", target: 1, how: "taller" },
            { kind: "move", target: 0, edge: "right" },
            { kind: "close", target: 0 },
          ],
          restores: [null, { kind: "leaf", id: "a" }],
        },
      },
    ],
  },
  resolve: resolveNoThrowHistory,
  model: (plan: Plan) => plan.ops.length,
  driver,
  check: checkNoThrow,
  calibrations: [
    {
      name: "a call that throws",
      law: NO_THROW_LAW,
      history: { fixed: "one of each operation" },
      corrupt: (trace) =>
        corruptStep(trace, 0, (step) => ({ ...step, threw: true, error: "boom" })),
    },
  ],
});

// 9. 存在しない id: 木に無い id を渡されたときのふるまい。

const MISSING_ID = "missing";
const UNKNOWN_ID_LAW = "unknown id";
const UNKNOWN_ID_AUTHORITY =
  "Decision by skanehira (GitHub skanehira), 2026-12-27: 木に無い id を渡されたときは何もしない (resizeLeaf は changed を false、ほかの操作は木を変えず、neighborOf は null)";

type MissingAction =
  | { kind: "resize"; how: ResizeKind }
  | { kind: "move"; edge: MoveEdge }
  | { kind: "close" }
  | { kind: "neighbor"; direction: LayoutDirection }
  | { kind: "split"; direction: SplitDirection };
type MissingHistory = { setup: SetupSpec[]; actions: MissingAction[] };

const missingActionArb: fc.Arbitrary<MissingAction> = fc.oneof(
  fc.record({ kind: fc.constant("resize"), how: resizeKindArb }),
  fc.record({ kind: fc.constant("move"), edge: moveEdgeArb }),
  fc.record({ kind: fc.constant("close") }),
  fc.record({ kind: fc.constant("neighbor"), direction: layoutDirectionArb }),
  fc.record({ kind: fc.constant("split"), direction: directionArb }),
);
const missingHistoryArb: fc.Arbitrary<MissingHistory> = fc.record({
  setup: fc.array(setupSpecArb, { maxLength: 3 }),
  actions: fc.array(missingActionArb, { maxLength: 4 }),
});

function resolveMissingHistory(history: MissingHistory): Plan {
  const built = setupOps(mLeaf("w0"), 1, history.setup);
  const ops = [...built.ops];
  let next = built.next;
  for (const action of history.actions) {
    if (action.kind === "resize") ops.push({ kind: "resize", id: MISSING_ID, how: action.how });
    else if (action.kind === "move") ops.push({ kind: "move", id: MISSING_ID, edge: action.edge });
    else if (action.kind === "close") ops.push({ kind: "close", id: MISSING_ID });
    else if (action.kind === "neighbor") {
      ops.push({ kind: "neighbor", id: MISSING_ID, direction: action.direction });
    } else
      ops.push({ kind: "split", id: MISSING_ID, newId: `m${next++}`, direction: action.direction });
  }
  return { ops };
}

function missingStates(plan: Plan): string[] {
  const states = new Set<string>();
  for (const op of plan.ops) {
    if ("id" in op && op.id === MISSING_ID) states.add(`unknown id on ${op.kind}`);
  }
  return [...states];
}

function checkMissingId(
  _plan: Plan,
  observations: ReadonlyArray<Observation>,
  expected: ExpectedStep[],
): Verdict {
  for (const step of stepValues(observations)) {
    const exp = expected[step.index];
    if (!exp) continue;
    const checkpoint = `step ${step.index}`;
    if (step.threw) {
      return violation(checkpoint, `${step.kind} が例外を投げた: ${step.error}`, UNKNOWN_ID_LAW, {
        actual: step.error,
        expected: "returns a value",
      });
    }
    const stateVerdict = differs(
      checkpoint,
      UNKNOWN_ID_LAW,
      stateOf(step),
      expectedStateOf(exp),
      "存在しない id の操作で木が変わった",
    );
    if (stateVerdict) return stateVerdict;
    const resultVerdict = differs(
      checkpoint,
      UNKNOWN_ID_LAW,
      step.result,
      exp.result,
      "存在しない id の操作の戻り値が違う",
    );
    if (resultVerdict) return resultVerdict;
  }
  return pass;
}

oracleProperty({
  id: "window-layout-unknown-id",
  law: {
    statement:
      "どの分割の木と、木に無い id についても、resizeLeaf は木を変えず changed を false にし、moveLeaf・closeLeaf・splitLeaf は木を変えず、neighborOf は null を返す。",
    authority: UNKNOWN_ID_AUTHORITY,
    limits: "木にある id を渡す通常の操作は、ほかの law が確かめる。",
  },
  owns: [
    "src/front/buffer/window-layout.ts#resizeLeaf",
    "src/front/buffer/window-layout.ts#moveLeaf",
    "src/front/buffer/window-layout.ts#closeLeaf",
    "src/front/buffer/window-layout.ts#splitLeaf",
    "src/front/buffer/window-layout.ts#neighborOf",
    "src/front/buffer/window-layout.ts#leafPath",
    "src/front/buffer/window-layout.ts#detachLeaf",
  ],
  histories: {
    arbitrary: missingHistoryArb,
    runs: 40,
    fixedSeeds: [FIXED_SEED],
    states: [
      "unknown id on resize",
      "unknown id on move",
      "unknown id on close",
      "unknown id on neighbor",
      "unknown id on split",
    ],
    constructed: [
      {
        name: "missing id resize",
        enters: ["unknown id on resize"],
        build: (generated: MissingHistory): MissingHistory => ({
          setup: [{ kind: "split", target: 0, direction: "vertical" }],
          actions: [{ kind: "resize", how: "widen" }, ...generated.actions.slice(0, 3)],
        }),
      },
      {
        name: "missing id move",
        enters: ["unknown id on move"],
        build: (generated: MissingHistory): MissingHistory => ({
          setup: [{ kind: "split", target: 0, direction: "vertical" }],
          actions: [{ kind: "move", edge: "right" }, ...generated.actions.slice(0, 3)],
        }),
      },
      {
        name: "missing id close",
        enters: ["unknown id on close"],
        build: (generated: MissingHistory): MissingHistory => ({
          setup: [{ kind: "split", target: 0, direction: "vertical" }],
          actions: [{ kind: "close" }, ...generated.actions.slice(0, 3)],
        }),
      },
      {
        name: "missing id neighbor",
        enters: ["unknown id on neighbor"],
        build: (generated: MissingHistory): MissingHistory => ({
          setup: [{ kind: "split", target: 0, direction: "vertical" }],
          actions: [{ kind: "neighbor", direction: "down" }, ...generated.actions.slice(0, 3)],
        }),
      },
      {
        name: "missing id split",
        enters: ["unknown id on split"],
        build: (generated: MissingHistory): MissingHistory => ({
          setup: [{ kind: "split", target: 0, direction: "vertical" }],
          actions: [{ kind: "split", direction: "horizontal" }, ...generated.actions.slice(0, 3)],
        }),
      },
    ],
  },
  resolve: resolveMissingHistory,
  reached: missingStates,
  model: expectedSteps,
  driver,
  check: checkMissingId,
  calibrations: [
    {
      name: "missing id resize reported changed",
      law: UNKNOWN_ID_LAW,
      history: { constructed: "missing id resize" },
      corrupt: (trace) => corruptStep(trace, 1, (step) => ({ ...step, result: true })),
    },
  ],
});

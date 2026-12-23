import { describe, expect, it } from "vite-plus/test";
import { WindowManager } from "./window-manager";
import { layoutIds } from "./window-layout";
import type { PromptSpec } from "./controller";

const prompt = (label: string): PromptSpec => ({
  label,
  target: "",
  verb: "送る",
  submit: () => true,
  close: () => {},
});

describe("分割ウィンドウの管理", () => {
  it(":new は操作中の分割ウィンドウの下、:vnew は右に新しい分割ウィンドウを作り、フォーカスを移す", () => {
    const manager = new WindowManager({ url: "/conversations/a" });
    const first = manager.focused;
    const below = manager.split("vertical", "/conversations/b");
    expect({ layout: layoutIds(manager.layout), focused: manager.focused }).toEqual({
      layout: [first, below.id],
      focused: below.id,
    });
    const right = manager.split("horizontal", "/conversations/c");
    expect(layoutIds(manager.layout)).toEqual([first, below.id, right.id]);
    expect(manager.focused).toBe(right.id);
  });

  it("閉じると木から外れ、並び順で次の分割ウィンドウへフォーカスを移す", () => {
    const manager = new WindowManager({ url: "/a" });
    const a = manager.focused;
    const b = manager.split("vertical", "/b");
    const c = manager.split("horizontal", "/c");
    manager.focus(b.id);
    expect(manager.close(b.id)?.nextFocus).toBe(c.id);
    expect(manager.focused).toBe(c.id);
    expect(layoutIds(manager.layout)).toEqual([a, c.id]);
    manager.focus(c.id);
    expect(manager.close(c.id)?.nextFocus).toBe(a);
    expect(manager.focused).toBe(a);
  });

  it("最後の 1 つの分割ウィンドウは閉じられない", () => {
    const manager = new WindowManager({ url: "/a" });
    expect(manager.close(manager.focused)).toBeNull();
    expect(manager.ids()).toEqual([manager.focused]);
  });

  it("同じ画面のパスを持つ分割ウィンドウを見つけ、別の分割ウィンドウへの画面の移動先を決める", () => {
    const manager = new WindowManager({ url: "/conversations/a?seq=1" });
    const a = manager.focused;
    const b = manager.split("vertical", "/conversations/b");
    expect(manager.findScreen("/conversations/a")).toBe(a);
    expect(manager.targetForScreen("/conversations/a?seq=2")).toEqual({ id: a, other: true });
    expect(manager.targetForScreen("/conversations/b?seq=1")).toEqual({ id: b.id, other: false });
    expect(manager.targetForScreen("/conversations/new")).toEqual({ id: b.id, other: false });
  });

  it("戻る・進むでは、URL の画面がどの分割ウィンドウかにあるならそこへ、無ければ記録した分割ウィンドウ (無ければ操作中の分割ウィンドウ) へ移す", () => {
    const manager = new WindowManager({ url: "/a" });
    const a = manager.focused;
    const b = manager.split("vertical", "/b");
    const c = manager.split("horizontal", "/c");
    expect(manager.historyTarget("/a", c.id)).toBe(a);
    expect(manager.historyTarget("/b?seq=1", c.id)).toBe(b.id);
    expect(manager.historyTarget("/elsewhere", b.id)).toBe(b.id);
    expect(manager.historyTarget("/elsewhere", "w-gone")).toBe(c.id);
    expect(manager.historyTarget("/elsewhere")).toBe(c.id);
  });

  it("保存した構成とフォーカスを戻し、新しく作る分割ウィンドウの id は保存と重ならない", () => {
    const manager = new WindowManager({ url: "/a" });
    const a = manager.focused;
    const b = manager.split("vertical", "/b");
    manager.setActive(b.id, "right");
    const saved = manager.save();
    const restored = WindowManager.restore(saved, { url: "/ignored" });
    expect({
      ids: restored.ids(),
      focused: restored.focused,
      b: restored.state(b.id),
      a: restored.state(a),
    }).toEqual({
      ids: [a, b.id],
      focused: b.id,
      b: {
        id: b.id,
        url: "/b",
        active: "right",
        mode: "NORMAL",
        prompt: null,
      },
      a: {
        id: a,
        url: "/a",
        active: "main",
        mode: "NORMAL",
        prompt: null,
      },
    });
    const c = restored.split("horizontal", "/c");
    expect([a, b.id]).not.toContain(c.id);
  });

  it("旧い保存 (分割の構成を持たない) は 1 つだけの分割ウィンドウの保存として読む", () => {
    const restored = WindowManager.restore(undefined, { url: "/conversations/a" });
    expect(restored.ids()).toHaveLength(1);
    expect(restored.current()).toMatchObject({ url: "/conversations/a", active: "main" });
  });

  it("再読み込みでは、URL の画面が保存した分割ウィンドウにあればその分割ウィンドウにフォーカスを移して URL を開く", () => {
    const manager = new WindowManager({ url: "/a" });
    const a = manager.focused;
    const b = manager.split("vertical", "/b");
    const saved = manager.save();
    const restored = WindowManager.restore(saved, { url: "/ignored" });
    const result = restored.openInitial("/a?seq=3", "e1");
    expect({ result, focused: restored.focused, a: restored.state(a) }).toEqual({
      result: { reset: false },
      focused: a,
      a: { id: a, url: "/a?seq=3", entry: "e1", active: "main", mode: "NORMAL", prompt: null },
    });
    expect(restored.ids()).toEqual([a, b.id]);
  });

  it("再読み込みで URL の画面が保存したどの分割ウィンドウにも無ければ、構成を戻さず 1 つの分割ウィンドウで開く", () => {
    const manager = new WindowManager({ url: "/a" });
    manager.split("vertical", "/b");
    const restored = WindowManager.restore(manager.save(), { url: "/ignored" });
    const result = restored.openInitial("/c");
    expect(result).toEqual({ reset: true });
    expect(restored.ids()).toHaveLength(1);
    expect(restored.current().url).toBe("/c");
  });

  it("分割ウィンドウごとに入力欄とモードを覚え、フォーカスを移しても保つ", () => {
    const manager = new WindowManager({ url: "/a" });
    const a = manager.focused;
    const b = manager.split("vertical", "/b");
    manager.openPrompt(a, {
      spec: prompt("指示"),
      promptId: 1,
      draft: "書きかけ",
      image: null,
      origin: "main",
    });
    manager.setMode(a, "INSERT");
    manager.openPrompt(b.id, {
      spec: prompt("別の指示"),
      promptId: 2,
      draft: "別の書きかけ",
      image: null,
      origin: "main",
    });
    manager.setMode(b.id, "NORMAL");
    manager.focus(a);
    expect({
      mode: manager.current().mode,
      draft: manager.current().prompt?.draft,
      id: manager.current().prompt?.promptId,
    }).toEqual({ mode: "INSERT", draft: "書きかけ", id: 1 });
    manager.focus(b.id);
    expect({
      mode: manager.current().mode,
      draft: manager.current().prompt?.draft,
      id: manager.current().prompt?.promptId,
    }).toEqual({ mode: "NORMAL", draft: "別の書きかけ", id: 2 });
  });

  it("左端の分割ウィンドウ (上下に積まれていれば上のもの) はツリーから Ctrl+w l で入る先になる", () => {
    const manager = new WindowManager({ url: "/a" });
    const a = manager.focused;
    const b = manager.split("horizontal", "/b");
    expect(manager.leftmostTop()).toBe(a);
    manager.focus(a);
    const c = manager.split("vertical", "/c");
    expect(manager.leftmostTop()).toBe(a);
    manager.focus(c.id);
    manager.split("horizontal", "/d");
    expect(manager.leftmostTop()).toBe(a);
    expect(b.id).not.toBe(a);
  });

  it("左右の隣は向きの側で上下が重なる分割ウィンドウから近いもの、同じなら重なりが大きいもの、同じなら並び順で先のものを選ぶ", () => {
    const manager = new WindowManager({ url: "/left" });
    const left = manager.focused;
    const right = manager.split("horizontal", "/right");
    manager.focus(left);
    const lower = manager.split("vertical", "/lower");
    expect(manager.neighbor(left, "right")).toBe(right.id);
    expect(manager.neighbor(right.id, "left")).toBe(left);
    expect(manager.neighbor(lower.id, "up")).toBe(left);
    expect(manager.neighbor(left, "down")).toBe(lower.id);
  });

  it("左右の隣は近さを重なりより先に比べ、重なりが同じなら並び順で先の分割ウィンドウを選ぶ", () => {
    const distance = new WindowManager({ url: "/a" });
    const a = distance.focused;
    const x = distance.split("horizontal", "/x");
    distance.focus(x.id);
    const y = distance.split("horizontal", "/y");
    const overlap = new WindowManager({ url: "/a" });
    const left = overlap.focused;
    const top = overlap.split("horizontal", "/r");
    overlap.focus(top.id);
    const lower = overlap.split("vertical", "/lower");
    overlap.focus(lower.id);
    overlap.split("vertical", "/deeper");
    const tie = new WindowManager({ url: "/a" });
    const tieLeft = tie.focused;
    const tieTop = tie.split("horizontal", "/r");
    tie.focus(tieTop.id);
    tie.split("vertical", "/lower");
    expect({
      distanceRight: distance.neighbor(a, "right"),
      distanceLeft: distance.neighbor(y.id, "left"),
      overlapRight: overlap.neighbor(left, "right"),
      tieRight: tie.neighbor(tieLeft, "right"),
    }).toEqual({
      distanceRight: x.id,
      distanceLeft: x.id,
      overlapRight: top.id,
      tieRight: tieTop.id,
    });
  });

  it("上下の隣も近さを重なりより先に比べ、重なりが大きい分割ウィンドウを選ぶ", () => {
    const distance = new WindowManager({ url: "/a" });
    const a = distance.focused;
    const x = distance.split("vertical", "/x");
    distance.focus(x.id);
    const y = distance.split("vertical", "/y");
    const downOverlap = new WindowManager({ url: "/a" });
    const top = downOverlap.focused;
    const bottom = downOverlap.split("vertical", "/b");
    downOverlap.focus(bottom.id);
    const left = downOverlap.split("horizontal", "/l");
    downOverlap.focus(left.id);
    downOverlap.split("horizontal", "/r");
    const upOverlap = new WindowManager({ url: "/a" });
    const upper = upOverlap.focused;
    const lower = upOverlap.split("vertical", "/bottom");
    upOverlap.focus(upper);
    const upLeft = upOverlap.split("horizontal", "/l");
    upOverlap.focus(upLeft.id);
    upOverlap.split("horizontal", "/r");
    expect({
      down: distance.neighbor(a, "down"),
      up: distance.neighbor(y.id, "up"),
      downOverlap: downOverlap.neighbor(top, "down"),
      upOverlap: upOverlap.neighbor(lower.id, "up"),
    }).toEqual({
      down: x.id,
      up: x.id,
      downOverlap: bottom.id,
      upOverlap: upper,
    });
  });

  it("左右の隣は近さが同じなら重なりが大きい分割ウィンドウを選ぶ", () => {
    const manager = new WindowManager({ url: "/w1" });
    const w1 = manager.focused;
    const w2 = manager.split("horizontal", "/w2");
    manager.focus(w1);
    const w3 = manager.split("horizontal", "/w3");
    manager.focus(w2.id);
    const w4 = manager.split("vertical", "/w4");
    manager.focus(w2.id);
    manager.split("vertical", "/w5");
    expect(manager.neighbor(w3.id, "right")).toBe(w4.id);
  });

  it("上下の隣は近さが同じなら重なりが大きい分割ウィンドウを選ぶ", () => {
    const manager = new WindowManager({ url: "/w1" });
    const w1 = manager.focused;
    const w2 = manager.split("vertical", "/w2");
    manager.focus(w1);
    const w3 = manager.split("vertical", "/w3");
    manager.focus(w2.id);
    const w4 = manager.split("horizontal", "/w4");
    manager.focus(w2.id);
    manager.split("horizontal", "/w5");
    expect(manager.neighbor(w3.id, "down")).toBe(w4.id);
  });

  it("向きの側でも重なりが無い分割ウィンドウは隣に選ばない", () => {
    const manager = new WindowManager({ url: "/a" });
    const a = manager.focused;
    const bottom = manager.split("vertical", "/bottom");
    manager.focus(a);
    const rightTop = manager.split("horizontal", "/r");
    manager.focus(bottom.id);
    const bottomLeft = manager.split("horizontal", "/l");
    const bottomRight = manager.split("horizontal", "/r2");
    expect({
      right: manager.neighbor(a, "right"),
      leftOfBottomRight: manager.neighbor(bottomRight.id, "left"),
      upOfBottomRight: manager.neighbor(bottomRight.id, "up"),
    }).toEqual({
      right: rightTop.id,
      leftOfBottomRight: bottomLeft.id,
      upOfBottomRight: rightTop.id,
    });
  });
});

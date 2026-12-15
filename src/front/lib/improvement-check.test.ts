import { describe, expect, it } from "vite-plus/test";
import type { ImprovementItem } from "../../shared/api/improvements";
import { canCheck, pruneChecks, toggleCheck, type ImprovementCheck } from "./improvement-check";

const item = (id: string, extra: Partial<ImprovementItem> = {}) =>
  ({ id, state: "open", headCommit: `${id}-head`, ...extra }) as ImprovementItem;
const check = (id: string): ImprovementCheck => ({ id, headCommit: `${id}-head` });

describe("改善案をチェックできるか", () => {
  it("状態が failed で、このタブで操作していなければ、チェックできる", () => {
    expect(canCheck(item("a", { state: "failed" }), false)).toBe(true);
  });

  it("issue の下書きの改善案 (先頭のコミットが無い) は、レビュー待ちでもチェックできず、付けようとしても付かない", () => {
    const draft = item("d", { headCommit: null });
    expect([canCheck(draft, false), toggleCheck([check("a")], draft)]).toEqual([
      false,
      { checks: [check("a")] },
    ]);
  });
});

describe("チェックを付けるか外す", () => {
  it("チェックしていない改善案は、そのときの先頭のコミットと一緒に足し、チェックした改善案は外す", () => {
    const added = toggleCheck([check("a")], item("b"));
    expect(added).toEqual({ checks: [check("a"), check("b")] });
    expect(toggleCheck([check("a"), check("b")], item("a"))).toEqual({ checks: [check("b")] });
  });

  it("100 件にチェックしているときは 101 件目を付けずに上限の文を返し、99 件なら 100 件目を付ける", () => {
    const checks = (count: number) =>
      Array.from({ length: count }, (_, index) => check(`c${index}`));
    expect(toggleCheck(checks(100), item("new"))).toEqual({
      checks: checks(100),
      error: "一度に反映できるのは 100 件までです",
    });
    expect(toggleCheck(checks(99), item("new"))).toEqual({ checks: [...checks(99), check("new")] });
  });
});

describe("読み直したときに外すチェック", () => {
  it("（US-089）チェックした改善案がほかの端末で反映か却下されると、その改善案のチェックが外れる", () => {
    const items = [item("kept"), item("applied", { state: "applying" })];
    expect(
      pruneChecks([check("kept"), check("applied"), check("rejected")], items, () => false),
    ).toEqual({
      checks: [check("kept")],
      removed: ["applied", "rejected"],
    });
  });

  it("先頭のコミットが変わった改善案と、このタブで操作した改善案のチェックを外す", () => {
    const items = [item("a", { headCommit: "new" }), item("b"), item("c")];
    expect(pruneChecks([check("a"), check("b"), check("c")], items, (id) => id === "b")).toEqual({
      checks: [check("c")],
      removed: ["a", "b"],
    });
  });
});

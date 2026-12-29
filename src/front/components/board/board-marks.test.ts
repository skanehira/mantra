import { describe, expect, it } from "vite-plus/test";
import {
  canMove,
  edgeTarget,
  markCard,
  markMessages,
  moveResultMessage,
  moveStatus,
  noMarks,
  reconcileMarks,
  removeMarks,
  shiftTarget,
  statusForColumn,
  type BoardMarks,
} from "./board-marks";

const open = (key: string) => ({
  key,
  conversationId: key.replace("conversation:", ""),
  closed: false,
});
const closed = (key: string) => ({
  key,
  conversationId: key.replace("conversation:", ""),
  closed: true,
});
const action = { key: "expand:done", closed: false };
const initialOrder = ["urgent", "reply", "design", "implement", "merge", "pr", "pending", "done"];
const marked = (keys: string[], column: string, target: string = column): BoardMarks => ({
  keys,
  column,
  target,
});

describe("カードをマークする", () => {
  it("マークが無いときに閉じていない会話のカードをマークすると、そのカードのカラムをマークしたカラムと移動先にする", () => {
    expect(markCard(open("conversation:a"), noMarks, "merge")).toEqual({
      marks: { keys: ["conversation:a"], column: "merge", target: "merge" },
    });
  });

  it("同じカラムのほかのカードもマークでき、マークしたカードで押すと外れる", () => {
    const first = markCard(open("conversation:a"), noMarks, "reply").marks;
    const second = markCard(open("conversation:b"), first, "reply").marks;
    expect(second).toEqual({
      keys: ["conversation:a", "conversation:b"],
      column: "reply",
      target: "reply",
    });
    expect(markCard(open("conversation:a"), second, "reply").marks).toEqual({
      keys: ["conversation:b"],
      column: "reply",
      target: "reply",
    });
  });

  it("最後の 1 件を外すとマークと移動先を消す", () => {
    const only = markCard(open("conversation:a"), noMarks, "reply").marks;
    expect(markCard(open("conversation:a"), only, "reply").marks).toEqual(noMarks);
  });

  it("別のカラムのカードはマークせず、メッセージを返す", () => {
    const marks = marked(["conversation:a"], "reply", "pending");
    expect(markCard(open("conversation:b"), marks, "design")).toEqual({
      marks,
      message: markMessages.otherColumn,
    });
  });

  it("終了した会話もマークでき、別のカラムのカードは別のカラムのメッセージを返す", () => {
    expect(markCard(closed("conversation:d"), noMarks, "done")).toEqual({
      marks: { keys: ["conversation:d"], column: "done", target: "done" },
    });
    const marks = marked(["conversation:a"], "reply");
    expect(markCard(closed("conversation:d"), marks, "done")).toEqual({
      marks,
      message: markMessages.otherColumn,
    });
  });

  it("会話でないカードは何もしない", () => {
    expect(markCard(action, noMarks, "done")).toEqual({ marks: noMarks });
    expect(markCard(undefined, noMarks, "done")).toEqual({ marks: noMarks });
  });
});

describe("移動先のカラムを選ぶ", () => {
  it("マークしたカラムから見て左右にあるいちばん近い候補のカラムへ移り、要対応・マージ承認・PR は飛ばす", () => {
    expect(shiftTarget(initialOrder, marked(["conversation:m"], "merge"), -1, 1)).toBe("implement");
    expect(shiftTarget(initialOrder, marked(["conversation:m"], "merge"), 1, 1)).toBe("pending");
    expect(shiftTarget(initialOrder, marked(["conversation:u"], "urgent"), 1, 1)).toBe("reply");
    expect(shiftTarget(initialOrder, marked(["conversation:p"], "pr"), -1, 1)).toBe("implement");
    expect(shiftTarget(initialOrder, marked(["conversation:p"], "pr"), 1, 1)).toBe("pending");
  });

  it("今の移動先のカラムから数えて移り、回数を付けても端を越えない", () => {
    const marks = marked(["conversation:r"], "reply", "design");
    expect(shiftTarget(initialOrder, marks, 1, 1)).toBe("implement");
    expect(shiftTarget(initialOrder, marks, 1, 2)).toBe("pending");
    expect(shiftTarget(initialOrder, marks, 1, 9)).toBe("done");
    expect(shiftTarget(initialOrder, marks, -1, 2)).toBe("reply");
    expect(shiftTarget(initialOrder, marks, -1, 9)).toBe("reply");
  });

  it("その向きに候補のカラムが無ければ動かない", () => {
    const atStart = marked(["conversation:u"], "urgent", "urgent");
    expect(shiftTarget(initialOrder, atStart, -1, 1)).toBe("urgent");
    const atEnd = marked(["conversation:d"], "done", "done");
    expect(shiftTarget(initialOrder, atEnd, 1, 1)).toBe("done");
  });

  it("0・^ と $ で、表示している並びの最初と最後の候補のカラムを選ぶ", () => {
    expect(edgeTarget(initialOrder, false)).toBe("reply");
    expect(edgeTarget(initialOrder, true)).toBe("done");
    const reordered = ["done", "pending", "pr", "merge", "implement", "design", "reply", "urgent"];
    expect(edgeTarget(reordered, false)).toBe("done");
    expect(edgeTarget(reordered, true)).toBe("reply");
  });

  it("並び替えたカラムの表示順に従って移動先を選ぶ", () => {
    const reordered = ["urgent", "design", "reply", "implement", "merge", "pr", "pending", "done"];
    const marks = marked(["conversation:r"], "reply", "reply");
    expect(shiftTarget(reordered, marks, 1, 1)).toBe("implement");
    expect(shiftTarget(reordered, marks, -1, 1)).toBe("design");
  });

  it("マークが無いときは移動先を変えない", () => {
    expect(shiftTarget(initialOrder, noMarks, 1, 1)).toBeNull();
  });
});

describe("移動先のカラムからステータスを引く", () => {
  it.each([
    ["reply", "reply"],
    ["design", "design"],
    ["implement", "implement"],
    ["pending", "pending"],
    ["done", "done"],
  ] as const)("%s へ移すと %s のステータスにする", (column, status) => {
    expect(statusForColumn(column)).toBe(status);
    expect(moveStatus(marked(["conversation:a"], "urgent", column))).toBe(status);
  });

  it("候補でないカラムと、移動先がマークしたカラムと同じときは移動できない", () => {
    expect(statusForColumn("urgent")).toBeNull();
    expect(statusForColumn("merge")).toBeNull();
    expect(statusForColumn("pr")).toBeNull();
    expect(canMove(marked(["conversation:a"], "reply", "reply"))).toBe(false);
    expect(canMove(marked(["conversation:a"], "urgent", "urgent"))).toBe(false);
    expect(moveStatus(marked(["conversation:a"], "reply", "reply"))).toBeNull();
    expect(moveStatus(noMarks)).toBeNull();
  });
});

describe("読み直しと移動のあとのマークを合わせる", () => {
  const columns = (reply: string[], done: string[] = []) => [
    { name: "urgent", keys: [] as string[] },
    { name: "reply", keys: reply },
    { name: "done", keys: done },
  ];

  it("マークしたカラムに残るカードのマークだけを保ち、移動先はカードが 0 枚になっても保つ", () => {
    const marks = marked(["conversation:a", "conversation:b"], "reply", "pending");
    expect(reconcileMarks(marks, columns(["conversation:a"]))).toEqual({
      keys: ["conversation:a"],
      column: "reply",
      target: "pending",
    });
  });

  it("別のカラムへ移った・閉じた・消えたカードのマークを外し、全部外れたら移動先も消す", () => {
    const marks = marked(["conversation:a", "conversation:b"], "reply", "pending");
    expect(reconcileMarks(marks, columns([], ["conversation:a", "conversation:b"]))).toEqual(
      noMarks,
    );
  });

  it("マークしたカラムに全部残るときは同じマークを返す", () => {
    const marks = marked(["conversation:a"], "reply", "pending");
    expect(reconcileMarks(marks, columns(["conversation:a"]))).toBe(marks);
  });

  it("移動に成功したカードのマークを外し、残りが無ければ移動先も消す", () => {
    const marks = marked(["conversation:a", "conversation:b"], "reply", "pending");
    expect(removeMarks(marks, new Set(["conversation:a"]))).toEqual({
      keys: ["conversation:b"],
      column: "reply",
      target: "pending",
    });
    expect(removeMarks(marks, new Set(["conversation:a", "conversation:b"]))).toEqual(noMarks);
  });
});

describe("移動の結果のメッセージ", () => {
  it("すべて移動したときはメッセージを出さない", () => {
    expect(moveResultMessage({ failed: false, message: null, remaining: 0 })).toBeNull();
  });

  it("判断待ちのカードが要対応に残ったときは、その件数を出す", () => {
    expect(moveResultMessage({ failed: false, message: null, remaining: 2 })).toEqual({
      message: "判断待ちのカード 2 件は要対応に残りました",
      kind: "info",
    });
  });

  it("失敗したカードがあるときは最初の失敗の message を出し、要対応に残った件数を続ける", () => {
    expect(
      moveResultMessage({
        failed: true,
        message: "閉じた会話のステータスは変えられません",
        remaining: 0,
      }),
    ).toEqual({
      message: "移動できませんでした: 閉じた会話のステータスは変えられません",
      kind: "error",
    });
    expect(moveResultMessage({ failed: true, message: null, remaining: 0 })).toEqual({
      message: "移動できませんでした",
      kind: "error",
    });
    expect(moveResultMessage({ failed: true, message: "変更できません", remaining: 1 })).toEqual({
      message: "移動できませんでした: 変更できません。判断待ちのカード 1 件は要対応に残りました",
      kind: "error",
    });
  });
});

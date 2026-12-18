import { describe, expect, it } from "vite-plus/test";
import {
  branchRemoval,
  worktreeSafety,
  type BranchRemovalInput,
  type WorktreeSafetyInput,
} from "./worktree-safety";

const clean: WorktreeSafetyInput = {
  main: false,
  conversations: [],
  locked: null,
  uncommittedCount: 0,
  uncommittedSample: [],
  unpushedCount: 0,
};

describe("worktree を消す前の判定", () => {
  it.each<[Partial<WorktreeSafetyInput>, string, string, number, string[]]>([
    [{ main: true, locked: "作業中" }, "main", "プロジェクトのディレクトリは消せません", 0, []],
    ...["working", "waiting_answer", "waiting_permission"].map<
      [Partial<WorktreeSafetyInput>, string, string, number, string[]]
    >((runState) => [
      { conversations: [{ title: "予約 API の壁打ち", runState }], locked: "作業中" },
      "running",
      "会話: 予約 API の壁打ち の AI が動いています。止めてから消してください",
      0,
      [],
    ]),
    [
      { locked: "作業中", uncommittedCount: 3 },
      "locked",
      "この worktree はロックされています: 作業中",
      0,
      [],
    ],
    [
      {
        uncommittedCount: 3,
        uncommittedSample: ["src/a.ts", "src/b.ts", "README.md"],
        unpushedCount: 2,
      },
      "uncommitted",
      "未コミットの変更があるため消していません (src/a.ts ほか 2 件)",
      3,
      ["src/a.ts", "src/b.ts", "README.md"],
    ],
    [
      { uncommittedCount: 1, uncommittedSample: ["a.ts"] },
      "uncommitted",
      "未コミットの変更があるため消していません (a.ts)",
      1,
      ["a.ts"],
    ],
    [{ unpushedCount: 2 }, "unpushed", "未 push のコミットがあるため消していません", 2, []],
  ])("安全でない材料 %j では最初の理由を返す", (patch, reason, message, count, sample) => {
    expect(worktreeSafety({ ...clean, ...patch })).toEqual({
      allowed: false,
      conflict: { code: "conflict", message, details: { reason, count, sample } },
    });
  });
  it("停止中の会話なら消せる", () => {
    expect(
      worktreeSafety({ ...clean, conversations: [{ title: null, runState: "stopped" }] }),
    ).toEqual({ allowed: true, conflict: null });
  });
});

const removable: BranchRemovalInput = {
  branchCreated: true,
  tip: "tip",
  openedElsewhere: false,
  unpushedCount: 0,
};

describe("worktree を消したあとにブランチを消すかの判定", () => {
  it.each<[string, Partial<BranchRemovalInput>, ReturnType<typeof branchRemoval>]>([
    [
      "アプリが作っていないブランチは何もしない",
      { branchCreated: false, openedElsewhere: true, unpushedCount: 1 },
      { action: "none" },
    ],
    ["ブランチが無ければ何もしない", { tip: null, openedElsewhere: true }, { action: "none" }],
    [
      "ほかの worktree が開いていれば残す",
      { openedElsewhere: true, unpushedCount: 1 },
      { action: "keep", message: "ほかの worktree で開いているため残しました" },
    ],
    [
      "先端に未 push のコミットがあれば残す",
      { unpushedCount: 1 },
      { action: "keep", message: "未 push のコミットがあるため残しました" },
    ],
  ])("%s", (_name, patch, expected) => {
    expect(branchRemoval({ ...removable, ...patch })).toEqual(expected);
  });
});

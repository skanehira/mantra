import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import {
  decideSelfUpdatePlan,
  selfUpdateFailureWaitMs,
  selectSelfUpdateTarget,
} from "./self-update-plan";

const commits = [
  "0000000000000000000000000000000000000001",
  "0000000000000000000000000000000000000002",
  "0000000000000000000000000000000000000003",
  "0000000000000000000000000000000000000004",
] as const;
const commit = fc.constantFrom(...commits);
const relation = fc.constantFrom(
  "not-default" as const,
  "dirty" as const,
  "fetch-failed" as const,
  "same" as const,
  "local-behind" as const,
  "origin-behind" as const,
  "diverged" as const,
);

function selectionInput(options: {
  relation:
    | "not-default"
    | "dirty"
    | "fetch-failed"
    | "same"
    | "local-behind"
    | "origin-behind"
    | "diverged";
  running: string;
  local: string;
  origin: string;
}) {
  const { relation, running, local, origin } = options;
  return {
    runningCommit: running,
    onDefaultBranch: relation !== "not-default",
    trackedChanges: relation === "dirty",
    fetched: relation !== "fetch-failed",
    localTip: local,
    originTip:
      relation === "same"
        ? local
        : relation === "diverged" && origin === local
          ? local === commits[0]
            ? commits[1]
            : commits[0]
          : origin,
    localIsAncestorOfOrigin: relation === "local-behind",
    originIsAncestorOfLocal: relation === "origin-behind",
  };
}

test.prop([commit, commit, commit])(
  "既定ブランチ・変更なし・取得できたときに origin が手元より進んでいれば、origin の先端を対象にする",
  (running, local, origin) => {
    const input = selectionInput({ relation: "local-behind", running, local, origin });
    const selected = selectSelfUpdateTarget(input);
    const expected = origin === running ? null : origin;
    expect(selected).toEqual({ target: expected, reason: null });
    const plan = decideSelfUpdatePlan({
      target: selected.target,
      runningCommit: running,
      targetDescendsFromRunning: true,
      targetDescendsFromHead: true,
      failure: null,
      now: 0,
    });
    expect(plan).toEqual(
      expected === null
        ? { action: "none", reason: null, clearFailure: false }
        : { action: "prepare", target: expected, clearFailure: false },
    );
  },
);

test.prop([commit, commit, commit, relation])(
  "条件ごとの対象の選び方が表と一致し、差があるときだけ理由を返す",
  (running, local, origin, relation) => {
    const input = selectionInput({ relation, running, local, origin });
    const selected = selectSelfUpdateTarget(input);
    const fetched = relation !== "fetch-failed";
    const tip = fetched ? origin : local;
    if (relation === "not-default" || relation === "dirty") {
      expect(selected.target).toBeNull();
      expect(selected.reason === null).toBe(tip === running);
      return;
    }
    if (relation === "diverged") {
      expect(selected.target).toBeNull();
      expect(selected.reason === null).toBe(
        input.localTip === running && input.originTip === running,
      );
      return;
    }
    if (relation === "fetch-failed") {
      expect(selected.target).toBe(local === running ? null : local);
      expect(selected.reason).toBeNull();
      return;
    }
    const target =
      relation === "local-behind" ? origin : relation === "origin-behind" ? local : local;
    expect(selected.target).toBe(target === running ? null : target);
    expect(selected.reason).toBeNull();
  },
);

test.prop([commit, commit, fc.integer({ min: 0, max: 10_000_000 })])(
  "同じ対象のコミットに失敗したあとは 30 分たつまで準備せず、ちょうど 30 分で準備する",
  (running, target, elapsed) => {
    const failure = { target, from: running, at: 1_000, reason: "失敗" };
    const plan = decideSelfUpdatePlan({
      target,
      runningCommit: running,
      targetDescendsFromRunning: true,
      targetDescendsFromHead: true,
      failure,
      now: 1_000 + elapsed,
    });
    if (elapsed < selfUpdateFailureWaitMs) {
      expect(plan).toEqual({ action: "none", reason: null, clearFailure: false });
    } else {
      expect(plan).toEqual({ action: "prepare", target, clearFailure: true });
    }
  },
);

test.prop([commit, commit, commit])(
  "対象が動いている版か HEAD の子孫でなければ準備せず、別の対象への失敗の記録は消す",
  (running, target, other) => {
    fc.pre(target !== running && other !== target);
    const failure = { target: other, from: running, at: 0, reason: "失敗" };
    expect(
      decideSelfUpdatePlan({
        target,
        runningCommit: running,
        targetDescendsFromRunning: false,
        targetDescendsFromHead: true,
        failure,
        now: 1,
      }),
    ).toEqual({
      action: "none",
      reason: "最新の既定ブランチが動いている版の子孫ではないので、自動の更新をしません。",
      clearFailure: true,
    });
    expect(
      decideSelfUpdatePlan({
        target,
        runningCommit: running,
        targetDescendsFromRunning: true,
        targetDescendsFromHead: false,
        failure: null,
        now: 1,
      }),
    ).toEqual({
      action: "none",
      reason: "最新の既定ブランチが HEAD の子孫ではないので、自動の更新をしません。",
      clearFailure: false,
    });
    expect(
      decideSelfUpdatePlan({
        target,
        runningCommit: running,
        targetDescendsFromRunning: true,
        targetDescendsFromHead: true,
        failure: { target, from: running, at: 0, reason: "失敗" },
        now: 1,
      }),
    ).toEqual({
      action: "none",
      reason: null,
      clearFailure: false,
    });
  },
);

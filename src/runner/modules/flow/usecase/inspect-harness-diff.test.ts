import { completion } from "../../../../test/completion";
import { err, ok } from "neverthrow";
import { expect, it, vi } from "vite-plus/test";
import type { AgentPort } from "../../conversation/domain/agent-port";
import type { Clock } from "../../conversation/domain/clock";
import { inspectHarnessDiff } from "./inspect-harness-diff";

const diff = "--- a/rules.md\n+++ b/rules.md\n@@ -1 +1 @@\n-規約\n+API キーはログに記録しない\n";
const safe = '["credentials_clear","project_clear"]';
const reply = (text: string) => ok(completion(text));
function setup() {
  const complete = vi.fn<AgentPort["complete"]>();
  const cancel = vi.fn<() => void>();
  const setTimeout = vi.fn<Clock["setTimeout"]>().mockReturnValue(cancel);
  const deps = {
    repo: {
      agentSettings: () => ({ agent: "codex" as const, apiProvider: null, selectedModel: null }),
    },
    agent: { complete },
    clock: { setTimeout },
  };
  return { deps, complete, setTimeout, cancel };
}

it("改善の AI に反映用の差分をそのまま一度だけ渡し、両項目が明示的に安全なら許可する", async () => {
  const { deps, complete, cancel } = setup();
  complete.mockResolvedValue(reply(safe));
  const result = await inspectHarnessDiff(deps, diff);
  expect(result).toEqual(ok(undefined));
  expect(complete.mock.calls).toEqual([
    [
      {
        agent: "codex",
        apiProvider: null,
        selectedModel: null,
        model: "large",
        purpose: "harness_diff",
        title: "ハーネスの反映前に差分を検査する",
        system: expect.any(String),
        prompt: diff,
        signal: expect.any(AbortSignal),
      },
    ],
  ]);
  expect(cancel).toHaveBeenCalledOnce();
});

it("（US-089）ハーネスの差分を検査する AI への指示は、ハーネスが mantra 専用であることと、mantra 自身の名前とアプリのツール・機能・規約を個別プロジェクトの情報に含めないことを伝える", async () => {
  const { deps, complete } = setup();
  complete.mockResolvedValue(reply(safe));
  await inspectHarnessDiff(deps, diff);
  const system = complete.mock.calls[0][0].system;
  expect(system).toContain("個別プロジェクトとは mantra 以外のプロジェクトを指す。");
  expect(system).toContain(
    "ハーネスは mantra 専用なので、mantra 自身の名前と、mantra のアプリのツール・機能・規約は個別プロジェクトの情報に含めない。",
  );
  expect(system).not.toContain("複数のプロジェクトで共有するハーネス");
});

const uncertain = "ハーネスの差分の安全性を判定できませんでした。";
it.each([
  [
    "認証情報の値",
    '["credentials_found","project_clear"]',
    "ハーネスの差分に認証情報の値が含まれています。",
  ],
  [
    "個別プロジェクトの情報",
    '["credentials_clear","project_found"]',
    "ハーネスの差分に個別プロジェクトの情報が含まれています。",
  ],
  ["認証情報が判定不能", '["credentials_unknown","project_clear"]', uncertain],
  ["プロジェクトが判定不能", '["credentials_clear","project_unknown"]', uncertain],
  ["判定が欠けている", '["credentials_clear"]', uncertain],
  ["本文を含む余分な項目", '["credentials_clear","project_clear","本文"]', uncertain],
  ["JSON でない応答", "すべて安全です。本文", uncertain],
])("差分の検査で%sなら反映を拒み、本文を含まない理由を返す", async (_, text, reason) => {
  const { deps, complete } = setup();
  complete.mockResolvedValue(reply(text));
  expect(await inspectHarnessDiff(deps, diff)).toEqual(err(reason));
  expect(complete).toHaveBeenCalledOnce();
});

it("空の差分は検査に渡さず判定不能にする", async () => {
  const { deps, complete } = setup();
  complete.mockResolvedValue(reply(safe));
  expect(await inspectHarnessDiff(deps, "  \n")).toEqual(err(uncertain));
  expect(complete).not.toHaveBeenCalled();
});

const failed = "ハーネスの差分を検査できませんでした。";
it.each(["失敗", "例外"])(
  "AI の呼び出しの%sではエージェントの文を返さず反映を拒む",
  async (failure) => {
    const { deps, complete } = setup();
    if (failure === "例外") complete.mockRejectedValue(new Error("応答の本文"));
    else complete.mockResolvedValue(err({ message: "応答の本文" }));
    expect(await inspectHarnessDiff(deps, diff)).toEqual(err(failed));
  },
);

it("検査が5分を過ぎたら呼び出しを中断し、応答を待たずに反映を拒む", async () => {
  const { deps, complete, setTimeout } = setup();
  complete.mockReturnValue(new Promise(() => {}));
  const pending = inspectHarnessDiff(deps, diff);
  const [[timeout, delay]] = setTimeout.mock.calls;
  await timeout();
  expect({
    delay,
    aborted: complete.mock.calls[0][0].signal?.aborted,
    result: await pending,
  }).toEqual({
    delay: 300000,
    aborted: true,
    result: err(failed),
  });
});

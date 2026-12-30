import { err, ok, type Result } from "neverthrow";
import { expect, it } from "vite-plus/test";
import {
  improvementErrors,
  type Improvement,
  type ImprovementState,
  type LastApply,
} from "../../../../shared/api/improvements";
import {
  improvementSubagentRefusal,
  improvementThreadRefusal,
} from "../../../../shared/improvements/tools";
import { updateGateMessage } from "../../../../shared/settings/update-gate";
import { AppToolRegistry } from "../../conversation/usecase/app-tool-registry";
import { createImprovementActions } from "../usecase/improvement-actions";
import type { ImprovementOperationError } from "../usecase/improvement-items";
import { registerImprovementTools } from "./improvement-tools";

const notFoundText = "改善案が見つかりません。improvement_list で一覧を確認してください。";

const toolInputs = [
  ["improvement_list", {}],
  ["improvement_view", { id: "i1" }],
  ["improvement_adopt", { id: "i1", adopted: true }],
  ["improvement_reject", { id: "i1", reason: "理由" }],
  ["improvement_round", { action: "start" }],
] as const;

function fixture(
  overrides: {
    kind?: "chat" | "thread";
    list?: (states?: ImprovementState[]) => Promise<Improvement[]>;
    lastApply?: () => LastApply | null;
    detail?: (id: string) => Promise<Improvement | null>;
    items?: {
      adopt: (
        id: string,
        adopted: boolean,
      ) => Result<{ state: "adopted" | "open" }, ImprovementOperationError>;
      reject: (
        id: string,
        reason: string,
      ) => Promise<Result<{ state: "rejected" }, ImprovementOperationError>>;
    };
    enabled?: () => boolean;
    manual?: (pickLimit?: number) => boolean;
    retry?: () => "started" | "running" | "empty";
    hasPending?: () => boolean;
    gate?: () => boolean;
  } = {},
) {
  const state = {
    entered: 0,
    pending: 0,
    list: 0,
    detail: 0,
    lastApply: 0,
    adopt: [] as [string, boolean][],
    reject: [] as [string, string][],
    manual: [] as (number | undefined)[],
    retry: 0,
  };
  const items = overrides.items ?? {
    adopt: (id: string, adopted: boolean) => {
      state.adopt.push([id, adopted]);
      return ok({ state: adopted ? ("adopted" as const) : ("open" as const) });
    },
    reject: async (id: string, reason: string) => {
      state.reject.push([id, reason]);
      return ok({ state: "rejected" as const });
    },
  };
  const actions = createImprovementActions({
    items,
    enabled: overrides.enabled ?? (() => true),
    manual: (pickLimit) => {
      state.manual.push(pickLimit);
      return (overrides.manual ?? (() => true))(pickLimit);
    },
    retry: () => {
      state.retry += 1;
      return (overrides.retry ?? (() => "started"))();
    },
    hasPending: overrides.hasPending ?? (() => false),
    updateGateConflict: () =>
      (overrides.gate?.() ?? false) ? { code: "conflict", message: updateGateMessage } : null,
    enterPendingWork: () => {
      state.entered += 1;
      state.pending += 1;
      return () => {
        state.pending -= 1;
      };
    },
  });
  const registry = new AppToolRegistry();
  registerImprovementTools(registry, {
    reader: {
      list: async (states) => {
        state.list += 1;
        return (overrides.list ?? (async () => []))(states);
      },
      lastApply: () => {
        state.lastApply += 1;
        return (overrides.lastApply ?? (() => null))();
      },
      detail: async (id) => {
        state.detail += 1;
        return (overrides.detail ?? (async () => null))(id);
      },
    },
    actions,
    conversation: () => ({ kind: overrides.kind ?? "chat" }),
  });
  const call = async (name: string, input: unknown, options: { subagent?: boolean } = {}) => {
    const tool = registry.all("chat").find((entry) => entry.name === name)!;
    const result = await tool.handler(input, {
      conversationId: "c1",
      projectId: "p",
      ...(options.subagent ? { subagent: true } : {}),
    });
    return {
      isError: result.isError,
      text: result.text,
      json: result.isError ? null : (JSON.parse(result.text) as unknown),
    };
  };
  return { state, call };
}

it("改善案のツールはスレッドとサブエージェントから呼ばれると断り、何も変えない", async () => {
  const thread = fixture({ kind: "thread" });
  for (const [name, input] of toolInputs) {
    expect(await thread.call(name, input)).toEqual({
      isError: true,
      text: improvementThreadRefusal,
      json: null,
    });
  }
  expect(thread.state).toEqual({
    entered: 0,
    pending: 0,
    list: 0,
    detail: 0,
    lastApply: 0,
    adopt: [],
    reject: [],
    manual: [],
    retry: 0,
  });

  const subagent = fixture();
  for (const [name, input] of toolInputs) {
    expect(await subagent.call(name, input, { subagent: true })).toEqual({
      isError: true,
      text: improvementSubagentRefusal,
      json: null,
    });
  }
  expect(subagent.state).toEqual({
    entered: 0,
    pending: 0,
    list: 0,
    detail: 0,
    lastApply: 0,
    adopt: [],
    reject: [],
    manual: [],
    retry: 0,
  });
});

it.each([
  ["返信中", improvementErrors.replying],
  ["反映中", improvementErrors.applying],
  ["載せ替え中", improvementErrors.rebasing],
  ["反映済みか却下済み", improvementErrors.itemUnavailable],
] as const)(
  "改善案の採用と却下は操作できない状態 (%s) のとき理由を返して何も変えない",
  async (_label, error) => {
    const f = fixture({
      items: {
        adopt: () => err(error),
        reject: async () => err(error),
      },
    });
    expect(await f.call("improvement_adopt", { id: "i1", adopted: true })).toEqual({
      isError: true,
      text: error.message,
      json: null,
    });
    expect(await f.call("improvement_reject", { id: "i1", reason: "理由" })).toEqual({
      isError: true,
      text: error.message,
      json: null,
    });
    expect(f.state.pending).toBe(0);
  },
);

it("改善案の採用と却下は改善案が見つからないとき一覧を確認するよう案内する", async () => {
  const f = fixture({
    items: {
      adopt: () => err(improvementErrors.notFound),
      reject: async () => err(improvementErrors.notFound),
    },
  });
  const expected = { isError: true, text: notFoundText, json: null };
  expect(await f.call("improvement_adopt", { id: "missing", adopted: true })).toEqual(expected);
  expect(await f.call("improvement_reject", { id: "missing", reason: "理由" })).toEqual(expected);
});

it("改善案のツールは採用・採用の取り消し・理由付きの却下を操作に渡し、処理中の印を掛ける", async () => {
  const f = fixture();
  expect(await f.call("improvement_adopt", { id: "i1", adopted: true })).toEqual({
    isError: false,
    text: '{"id":"i1","state":"adopted"}',
    json: { id: "i1", state: "adopted" },
  });
  expect(await f.call("improvement_adopt", { id: "i1", adopted: false })).toEqual({
    isError: false,
    text: '{"id":"i1","state":"open"}',
    json: { id: "i1", state: "open" },
  });
  expect(await f.call("improvement_reject", { id: "i1", reason: " 理由 " })).toEqual({
    isError: false,
    text: '{"id":"i1","state":"rejected"}',
    json: { id: "i1", state: "rejected" },
  });
  expect(f.state.adopt).toEqual([
    ["i1", true],
    ["i1", false],
  ]);
  expect(f.state.reject).toEqual([["i1", " 理由 "]]);
  expect(f.state.entered).toBe(3);
  expect(f.state.pending).toBe(0);
});

it("改善案の却下は空白だけの理由と 500 文字を超える理由を断り、500 文字ちょうどは受け付ける", async () => {
  const f = fixture();
  expect(await f.call("improvement_reject", { id: "i1", reason: "  " })).toEqual({
    isError: true,
    text: "却下の理由を書いてください。",
    json: null,
  });
  expect(await f.call("improvement_reject", { id: "i1", reason: "𠮷".repeat(501) })).toEqual({
    isError: true,
    text: "却下の理由は 500 文字までにしてください。",
    json: null,
  });
  const exact = "𠮷".repeat(500);
  expect(await f.call("improvement_reject", { id: "i1", reason: exact })).toEqual({
    isError: false,
    text: '{"id":"i1","state":"rejected"}',
    json: { id: "i1", state: "rejected" },
  });
  expect(f.state.reject).toEqual([["i1", exact]]);
});

it("改善案の手動の回は更新中のゲート中と回が動いているときに理由を返し、拾う会話の件数を操作に渡す", async () => {
  const gated = fixture({ gate: () => true });
  expect(await gated.call("improvement_round", { action: "start" })).toEqual({
    isError: true,
    text: updateGateMessage,
    json: null,
  });
  expect(gated.state.manual).toEqual([]);
  expect(gated.state.entered).toBe(1);

  const running = fixture({ manual: () => false });
  expect(await running.call("improvement_round", { action: "start" })).toEqual({
    isError: true,
    text: "回が動いています。終わってから、もう一度始めてください",
    json: null,
  });
  expect(running.state.manual).toEqual([undefined]);

  const started = fixture();
  expect(await started.call("improvement_round", { action: "start" })).toEqual({
    isError: false,
    text: '{"started":true}',
    json: { started: true },
  });
  expect(await started.call("improvement_round", { action: "start", pick_limit: 3 })).toEqual({
    isError: false,
    text: '{"started":true}',
    json: { started: true },
  });
  expect(started.state.manual).toEqual([undefined, 3]);
  expect(started.state.entered).toBe(2);
  expect(started.state.pending).toBe(0);
});

it("（US-104）改善を止めているときに件数を指定せずに手動の回を始めようとすると、件数を入れるように理由を返す", async () => {
  const f = fixture({ enabled: () => false });
  expect(await f.call("improvement_round", { action: "start" })).toEqual({
    isError: true,
    text: "改善を止めているときは、拾う会話の件数を入れてください",
    json: null,
  });
  expect(f.state.manual).toEqual([]);
  expect(await f.call("improvement_round", { action: "start", pick_limit: 2 })).toEqual({
    isError: false,
    text: '{"started":true}',
    json: { started: true },
  });
  expect(f.state.manual).toEqual([2]);
});

it("改善案のやり直しの回は更新中のゲート中・回が動いているとき・やり直す対象が無いときに理由を返し、始められるときは始める", async () => {
  const gated = fixture({ gate: () => true });
  expect(await gated.call("improvement_round", { action: "retry" })).toEqual({
    isError: true,
    text: updateGateMessage,
    json: null,
  });
  expect(gated.state.retry).toBe(0);

  const running = fixture({ retry: () => "running" });
  expect(await running.call("improvement_round", { action: "retry" })).toEqual({
    isError: true,
    text: "回が動いています。終わってから、もう一度始めてください",
    json: null,
  });

  const empty = fixture({ retry: () => "empty" });
  expect(await empty.call("improvement_round", { action: "retry" })).toEqual({
    isError: true,
    text: "作れなかった改善案はありません",
    json: null,
  });

  const started = fixture();
  expect(await started.call("improvement_round", { action: "retry" })).toEqual({
    isError: false,
    text: '{"started":true}',
    json: { started: true },
  });
  expect(started.state.retry).toBe(1);
  expect(started.state.entered).toBe(1);
  expect(started.state.pending).toBe(0);
});

it("改善案のツールは入力の誤りと見つからない改善案に理由を返して操作しない", async () => {
  const f = fixture();
  expect(await f.call("improvement_list", { state: "unknown" })).toEqual({
    isError: true,
    text: "state は open・adopted・applying・applied・rejected のどれかにしてください。",
    json: null,
  });
  expect(await f.call("improvement_view", {})).toEqual({
    isError: true,
    text: "id を指定してください。",
    json: null,
  });
  expect(await f.call("improvement_view", { id: "missing" })).toEqual({
    isError: true,
    text: notFoundText,
    json: null,
  });
  expect(await f.call("improvement_adopt", { id: "i1", adopted: "yes" })).toEqual({
    isError: true,
    text: "id と adopted (真偽) を指定してください。",
    json: null,
  });
  expect(await f.call("improvement_round", { action: "other" })).toEqual({
    isError: true,
    text: "action は start か retry にしてください。",
    json: null,
  });
  expect(await f.call("improvement_round", { action: "start", pick_limit: 0 })).toEqual({
    isError: true,
    text: "pick_limit は 1 以上の整数で指定してください。",
    json: null,
  });
  expect(await f.call("improvement_round", { action: "retry", pick_limit: 1 })).toEqual({
    isError: true,
    text: "retry のときは pick_limit を指定しないでください。",
    json: null,
  });
  expect(await f.call("improvement_round", { action: "start", extra: true })).toEqual({
    isError: true,
    text: "action と pick_limit だけを指定してください。",
    json: null,
  });
  expect(f.state).toMatchObject({
    entered: 0,
    list: 0,
    adopt: [],
    reject: [],
    manual: [],
    retry: 0,
  });
});

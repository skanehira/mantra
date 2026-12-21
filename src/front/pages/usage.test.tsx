import { render } from "@testing-library/react";
import { expect, it } from "vite-plus/test";
import { Layout } from "../buffer/Layout";
import { BufferController } from "../buffer/controller";
import { rateLimitMessage, UsagePage } from "./usage";
import { itemTexts, itemWindow } from "../items/item-window.test-support";
import type { UsageReport } from "../../shared/api/usage";

const emptyTotals = { tokens5h: 0, tokens7d: 0 };

it.each([
  { status: "allowed", resetsAt: null, usingOverage: true, expected: "余裕があります" },
  {
    status: "allowed_warning",
    resetsAt: null,
    usingOverage: false,
    expected: "残りが少なくなっています",
  },
  {
    status: "rejected",
    resetsAt: 20,
    usingOverage: false,
    expected: "上限に達しました。15:00 に戻ります",
  },
  { status: "rejected", resetsAt: 20, usingOverage: true, expected: "超過分の利用で続けています" },
] as const)("利用枠の観測を文で示す $status $usingOverage", ({ expected, ...rateLimit }) => {
  expect(rateLimitMessage({ ...rateLimit, observedAt: 10 }, () => "15:00")).toBe(expected);
});

function renderUsage(usage: UsageReport) {
  render(
    <Layout
      controller={new BufferController()}
      main={
        <UsagePage usage={usage} formatClock={() => "15:00"} formatObserved={() => "11/28 15:00"} />
      }
    />,
  );
  return itemTexts(itemWindow());
}

it("プロバイダーとモデルの組ごとのトークン数、エージェント、プロジェクトと会話の順に表示し、料金を含めない", () => {
  const texts = renderUsage({
    now: 100,
    rateLimit: null,
    models: [
      {
        provider: "ollama-cloud",
        model: "deepseek-v4.1-flash:1214",
        tokens5h: 2_400_000,
        tokens7d: 1_180_000_000,
      },
      { provider: "default", model: "claude-haiku", tokens5h: 50_000, tokens7d: 400_000 },
      {
        provider: "fireworks",
        model: "deepseek-v4p1-flash-1214-ultrafast",
        tokens5h: 0,
        tokens7d: 7_000,
      },
      { provider: "openai", model: null, tokens5h: 0, tokens7d: 12_300 },
    ],
    agents: [
      {
        agent: "claude",
        total: { tokens5h: 2_450_000, tokens7d: 1_180_400_000 },
        conversations: { tokens5h: 900_000, tokens7d: 1_176_000_000 },
        subagents: { tokens5h: 1_500_000, tokens7d: 4_000_000 },
        appCalls: {
          tokens5h: 50_000,
          tokens7d: 400_000,
          purposes: [{ purpose: "title", tokens5h: 50_000, tokens7d: 400_000 }],
        },
      },
      {
        agent: "codex",
        total: { tokens5h: 0, tokens7d: 12_300 },
        conversations: { tokens5h: 0, tokens7d: 12_300 },
        subagents: emptyTotals,
        appCalls: { ...emptyTotals, purposes: [] },
      },
      {
        agent: null,
        total: { tokens5h: 0, tokens7d: 5 },
        conversations: { tokens5h: 0, tokens7d: 5 },
        subagents: emptyTotals,
        appCalls: { ...emptyTotals, purposes: [] },
      },
    ],
    projects: [
      {
        projectId: "p",
        name: "在庫",
        total: { tokens5h: 2_400_000, tokens7d: 1_180_012_300 },
        conversations: [
          { conversationId: "c1", title: "整理", tokens5h: 2_400_000, tokens7d: 1_180_000_000 },
          { conversationId: "c2", title: "調査", tokens5h: 0, tokens7d: 12_300 },
        ],
      },
    ],
  });
  expect(texts).toEqual([
    "Claude Code（デフォルト）の利用枠",
    "まだ分かりません。Claude Code のデフォルト接続で利用枠の通知を受けると表示します",
    "プロバイダー・モデル別の利用量",
    "プロバイダー  モデル  直近 5 時間のトークン  直近 7 日のトークン",
    "Ollama Cloud  deepseek-v4.1-flash:1214  2.4M  1.1B",
    "デフォルト  claude-haiku  50.0k  400.0k",
    "Fireworks  deepseek-v4p1-flash-1214-ultrafast  0  7.0k",
    "OpenAI  不明  0  12.3k",
    "エージェントごとの利用量",
    "名前  直近 5 時間のトークン  直近 7 日のトークン",
    "Claude Code  2.4M  1.1B",
    "  会話  900.0k  1.1B",
    "  サブエージェント  1.5M  4.0M",
    "  アプリの AI 呼び出し  50.0k  400.0k",
    "    会話の題名  50.0k  400.0k",
    "Codex  0  12.3k",
    "  会話  0  12.3k",
    "不明  0  5",
    "  会話  0  5",
    "プロジェクトと会話ごとの利用量",
    "名前  直近 5 時間のトークン  直近 7 日のトークン",
    "在庫  2.4M  1.1B",
    "  整理  2.4M  1.1B",
    "  調査  0  12.3k",
    "プロジェクト別の集計にはアプリの AI 呼び出しを含めません。",
    "会話に結びつかない呼び出しは「すべて」でだけ数えます。",
  ]);
  expect(texts.join("\n")).not.toMatch(/料金|\\$|costUsd/);
  expect(document.querySelectorAll(".cm-editor")).toHaveLength(0);
});

it("利用枠があれば状態と確認時刻を出し、直近 7 日の記録が無ければその旨だけを出す", () => {
  const texts = renderUsage({
    now: 100,
    rateLimit: {
      status: "rejected",
      resetsAt: 10,
      observedAt: 10,
      usingOverage: false,
    },
    models: [],
    agents: [],
    projects: [],
  });
  expect(texts).toEqual([
    "Claude Code（デフォルト）の利用枠",
    "上限に達しました。15:00 に戻ります",
    "確認した時刻: 11/28 15:00",
    "戻る時刻を過ぎました。Claude Code のデフォルト接続で次の通知を受けると更新します",
    "プロバイダー・モデル別の利用量",
    "直近 7 日のトークンの記録はありません",
  ]);
});

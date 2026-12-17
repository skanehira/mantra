import { render } from "@testing-library/react";
import { expect, it } from "vite-plus/test";
import { Layout } from "../buffer/Layout";
import { BufferController } from "../buffer/controller";
import { rateLimitMessage, UsagePage } from "./usage";
import { itemTexts, itemWindow } from "../items/item-window.test-support";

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

it("プロジェクト・issue・issueの無い会話の桁と料金を表示する", () => {
  render(
    <Layout
      controller={new BufferController()}
      main={
        <UsagePage
          usage={{
            now: 100,
            rateLimit: null,
            agents: [],
            projects: [
              {
                projectId: "p",
                name: "在庫",
                total: { tokens5h: 1024, tokens7d: 24_000, costUsd7d: 2.1 },
                issues: [
                  {
                    issueId: "i",
                    number: 12,
                    title: "整理",
                    tokens5h: 1000,
                    tokens7d: 20_000,
                    costUsd7d: 2,
                  },
                ],
                withoutIssue: { tokens5h: 24, tokens7d: 4000, costUsd7d: 0.1 },
              },
              {
                projectId: "free",
                name: "試行",
                total: { tokens5h: 20, tokens7d: 20, costUsd7d: 0 },
                issues: [],
                withoutIssue: { tokens5h: 20, tokens7d: 20, costUsd7d: 0 },
              },
            ],
          }}
          formatClock={() => "15:00"}
          formatObserved={() => "11/28 15:00"}
        />
      }
    />,
  );
  expect(itemTexts(itemWindow())).toEqual([
    "利用枠",
    "まだ分かりません。AI が動くと分かります",
    "エージェントごとの利用量",
    "直近 7 日に AI は動いていません",
    "プロジェクトと issue ごとの利用量",
    "在庫  1,024  24,000  $2.10",
    "  #12 整理  1,000  20,000  $2.00",
    "  issue の無い会話  24  4,000  $0.10",
    "試行  20  20  $0.00",
    "  issue の無い会話  20  20  $0.00",
    "料金の目安は API の料金に換算した値で、サブスクリプションの請求額ではありません",
    "Codex と DeepSeek Harness は料金を知らせないので、料金の目安を「—」で示します",
    "サブエージェントの料金は、会話の料金に含まれます",
    "プロジェクトと issue ごとの利用量は、アプリの AI 呼び出しを含みません",
    "タスクの分類・改善案など、会話に結びつかない呼び出しは「すべて」の表示でだけ数えます",
  ]);
  expect(document.querySelectorAll(".cm-editor")).toHaveLength(0);
});

it("Codex のプロジェクトと issue、子の実行、DeepSeek Harness の料金を — にし、トークンのない内訳は出さない", () => {
  const none = { tokens5h: 0, tokens7d: 0, costUsd7d: null };
  const chat = { tokens5h: 0, tokens7d: 1000, costUsd7d: null };
  const child = { tokens5h: 10, tokens7d: 20, costUsd7d: null };
  const total = { tokens5h: 10, tokens7d: 1020, costUsd7d: null };
  const app = { tokens5h: 15, tokens7d: 15, costUsd7d: null };
  render(
    <Layout
      controller={new BufferController()}
      main={
        <UsagePage
          usage={{
            now: 100,
            rateLimit: null,
            agents: [
              {
                agent: "codex",
                total,
                conversations: chat,
                subagents: child,
                appCalls: { ...none, purposes: [] },
              },
              {
                agent: "dsh",
                total: app,
                conversations: none,
                subagents: none,
                appCalls: { ...app, purposes: [{ purpose: "timeline_report", ...app }] },
              },
            ],
            projects: [
              {
                projectId: "p",
                name: "注文",
                total,
                issues: [{ issueId: "i", number: 1, title: "整理", ...total }],
                withoutIssue: none,
              },
            ],
          }}
          formatClock={() => ""}
          formatObserved={() => ""}
        />
      }
    />,
  );
  expect(itemTexts(itemWindow()).slice(2, -5)).toEqual([
    "エージェントごとの利用量",
    "Codex  10  1,020  —",
    "  会話  0  1,000  —",
    "  サブエージェント  10  20  —",
    "DeepSeek Harness  15  15  —",
    "  アプリの AI 呼び出し  15  15  —",
    "    タイムラインの定期レポート  15  15  —",
    "プロジェクトと issue ごとの利用量",
    "注文  10  1,020  —",
    "  #1 整理  10  1,020  —",
    "  issue の無い会話  0  0  —",
  ]);
});

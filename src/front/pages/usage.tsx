import { legacyAgentNames } from "../../shared/agent";
import { formatTokenCount } from "../../shared/activity/stage";
import type {
  UsagePurpose,
  UsageRateLimit,
  UsageReport,
  UsageTotals,
} from "../../shared/api/usage";
import { Frame } from "../buffer/Frame";
import type { ColumnDef, LineInfo } from "../buffer/line";
import { LifecycleBuffer } from "../components/lifecycle/LifecycleBuffer";

export const usageTitle = "利用量";
const modelColumns: ColumnDef = {
  name: "usage-model",
  widths: [20, 36, 17, 17],
  align: ["left", "left", "right", "right"],
  wrap: [false, true, false, false],
};
const usageColumns: ColumnDef = {
  name: "usage",
  widths: [36, 17, 17],
  align: ["left", "right", "right"],
};
const columns = [modelColumns, usageColumns];
const providerNames: Record<string, string> = {
  default: "デフォルト",
  "ollama-cloud": "Ollama Cloud",
  fireworks: "Fireworks",
  openai: "OpenAI",
};
const purposeNames: Record<UsagePurpose, string> = {
  title: "会話の題名",
  task_category: "タスクの分類",
  timeline_report: "タイムラインの定期レポート",
  lesson_extract: "教訓を拾う",
  lesson_consolidate: "教訓をまとめる",
  improvement: "改善案を作る",
  harness_diff: "ハーネスの差分の検査",
  other: "その他",
};

export function rateLimitMessage(
  rate: UsageRateLimit,
  formatClock: (at: number) => string,
): string {
  if (rate.status === "rejected" && rate.usingOverage) return "超過分の利用で続けています";
  switch (rate.status) {
    case "allowed":
      return "余裕があります";
    case "allowed_warning":
      return "残りが少なくなっています";
    case "rejected":
      return rate.resetsAt === null
        ? "上限に達しました"
        : `上限に達しました。${formatClock(rate.resetsAt)} に戻ります`;
  }
}

function row(id: string, cells: string[], colDef: string, strong = false): LineInfo {
  return {
    id,
    kind: "row",
    colDef,
    text: cells.join("  "),
    cols: cells,
    strong,
  };
}

function modelRow(id: string, cells: string[], strong = false): LineInfo {
  return row(id, cells, "usage-model", strong);
}

function usageRow(id: string, name: string, totals: UsageTotals, strong = false): LineInfo {
  return row(
    id,
    [
      name.replace(/[\r\n]/g, " "),
      formatTokenCount(totals.tokens5h),
      formatTokenCount(totals.tokens7d),
    ],
    "usage",
    strong,
  );
}

function providerLabel(provider: string | null): string {
  return provider === null ? "不明" : (providerNames[provider] ?? provider);
}

export function UsagePage({
  usage,
  formatClock,
  formatObserved,
}: {
  usage: UsageReport;
  formatClock: (at: number) => string;
  formatObserved: (at: number) => string;
}) {
  const { agents, projects, rateLimit, models } = usage;
  const lines: LineInfo[] = [
    { kind: "heading", text: "Claude Code（デフォルト）の利用枠" },
    {
      kind: "note",
      text: rateLimit
        ? rateLimitMessage(rateLimit, formatClock)
        : "まだ分かりません。Claude Code のデフォルト接続で利用枠の通知を受けると表示します",
    },
  ];
  if (rateLimit) {
    lines.push({ kind: "note", text: `確認した時刻: ${formatObserved(rateLimit.observedAt)}` });
    if (rateLimit.resetsAt !== null && usage.now >= rateLimit.resetsAt)
      lines.push({
        kind: "note",
        text: "戻る時刻を過ぎました。Claude Code のデフォルト接続で次の通知を受けると更新します",
      });
  }
  lines.push({ kind: "heading", text: "プロバイダー・モデル別の利用量" });
  if (models.length === 0 && agents.length === 0 && projects.length === 0) {
    lines.push({ kind: "note", text: "直近 7 日のトークンの記録はありません" });
    return (
      <Frame title={usageTitle} side="main">
        <LifecycleBuffer side="main" viewName="usage" columns={columns} lines={lines} />
      </Frame>
    );
  }
  lines.push(
    modelRow("model-head", [
      "プロバイダー",
      "モデル",
      "直近 5 時間のトークン",
      "直近 7 日のトークン",
    ]),
  );
  if (models.length === 0)
    lines.push({ kind: "note", text: "直近 7 日のトークンの記録はありません" });
  for (const [index, entry] of models.entries())
    lines.push(
      modelRow(`model:${index}`, [
        providerLabel(entry.provider),
        entry.model ?? "不明",
        formatTokenCount(entry.tokens5h),
        formatTokenCount(entry.tokens7d),
      ]),
    );
  if (agents.length > 0) {
    lines.push({ kind: "heading", text: "エージェントごとの利用量" });
    lines.push(
      row("agent-head", ["名前", "直近 5 時間のトークン", "直近 7 日のトークン"], "usage"),
    );
    for (const { agent, total, conversations, subagents, appCalls } of agents) {
      const name = agent === null ? "不明" : legacyAgentNames[agent];
      lines.push(usageRow(`agent:${agent ?? "unknown"}`, name, total, true));
      if (conversations.tokens7d > 0)
        lines.push(usageRow(`${agent}:conversations`, "  会話", conversations));
      if (subagents.tokens7d > 0)
        lines.push(usageRow(`${agent}:subagents`, "  サブエージェント", subagents));
      if (appCalls.tokens7d > 0) {
        lines.push(usageRow(`${agent}:app`, "  アプリの AI 呼び出し", appCalls));
        for (const entry of appCalls.purposes)
          lines.push(
            usageRow(`${agent}:${entry.purpose}`, "    " + purposeNames[entry.purpose], entry),
          );
      }
    }
  }
  if (projects.length > 0) {
    lines.push({ kind: "heading", text: "プロジェクトと会話ごとの利用量" });
    lines.push(
      row("project-head", ["名前", "直近 5 時間のトークン", "直近 7 日のトークン"], "usage"),
    );
    for (const project of projects) {
      lines.push(usageRow(project.projectId, project.name, project.total, true));
      for (const conversation of project.conversations)
        lines.push(usageRow(conversation.conversationId, `  ${conversation.title}`, conversation));
    }
  }
  lines.push(
    { kind: "note", text: "プロジェクト別の集計にはアプリの AI 呼び出しを含めません。" },
    { kind: "note", text: "会話に結びつかない呼び出しは「すべて」でだけ数えます。" },
  );
  return (
    <Frame title={usageTitle} side="main">
      <LifecycleBuffer side="main" viewName="usage" columns={columns} lines={lines} />
    </Frame>
  );
}

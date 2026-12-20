import { z } from "zod";
import type { AppToolRegistry } from "../../conversation/usecase/app-tool-registry";
import type { WatchPullRequests } from "../usecase/watch-pull-requests";

const input = { url: z.string() };
const recorded = { text: "記録しました", isError: false };
const invalidUrlMessage =
  "GitHub の PR の URL を指定してください (例: https://github.com/owner/repo/pull/12)";
const pullRequestUrlPattern = /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/(\d+)$/;

export function normalizePullRequestUrl(raw: string): { url: string; number: number } | null {
  const trimmed = raw
    .trim()
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "");
  const match = pullRequestUrlPattern.exec(trimmed);
  if (!match) return null;
  const number = Number(match[1]);
  if (!Number.isSafeInteger(number) || number <= 0) return null;
  return { url: trimmed, number };
}

export function registerPullRequestTool(
  registry: AppToolRegistry,
  deps: { watch: Pick<WatchPullRequests, "reportPullRequest"> },
): void {
  registry.register(
    {
      name: "report_pull_request",
      description:
        "この会話で作った GitHub の PR の URL を mantra に知らせます。mantra は PR の状態を GitHub で確かめ、会話の工程と一覧の表示に使います。",
      input,
      alwaysLoad: true,
      autoAllow: true,
      handler: async (value, context) => {
        const parsed = z.object(input).safeParse(value);
        if (typeof parsed.data?.url !== "string") return { text: invalidUrlMessage, isError: true };
        const normalized = normalizePullRequestUrl(parsed.data.url);
        if (normalized === null) return { text: invalidUrlMessage, isError: true };
        deps.watch.reportPullRequest({
          conversationId: context.conversationId,
          url: normalized.url,
          number: normalized.number,
        });
        return recorded;
      },
    },
    ["chat"],
  );
}

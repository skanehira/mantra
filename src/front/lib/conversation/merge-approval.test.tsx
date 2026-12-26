import { describe, expect, it, vi } from "vite-plus/test";
import { BufferController } from "../../buffer/controller";
import { mergedMessage, mergeConversation, prMergeConversation } from "./merge-approval";
import type { ConversationApi } from "./types";

describe("マージ承認の画面の文と操作", () => {
  it("マージが済んだときの文に題名と既定ブランチを出し、閉じられなかった issue があれば番号を添える", () => {
    expect(mergedMessage("注文 CSV を直す", "main")).toBe(
      "注文 CSV を直す を main にマージしました",
    );
    expect(mergedMessage("注文 CSV を直す", "main", [13, 14])).toBe(
      "注文 CSV を直す を main にマージしました。issue #13、#14 を閉じられませんでした",
    );
  });

  it("マージの結果は列に並んだことを読み直し、サーバーの文を出さない", async () => {
    const notify = vi.fn();
    const controller = new BufferController({ notify });
    const refresh = vi.fn(async () => undefined);
    const merge = vi.fn<ConversationApi["merge"]>(async () => ({ result: "queued", position: 2 }));
    await mergeConversation({ api: { merge }, id: "c", controller, refresh });
    expect(notify).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("マージの API が失敗しても、読み直した状態が queued・merging・failed・merged なら文を出さない", async () => {
    for (const state of [
      { state: "queued" as const, position: 1 },
      { state: "merging" as const, startedAt: 1000, phase: "pushing" as const, issue: null },
      { state: "failed" as const, error: "失敗" },
      { state: "merged" as const, failedIssues: [] },
    ]) {
      const notify = vi.fn();
      const merge = vi.fn<ConversationApi["merge"]>(async () => {
        throw new Error("マージの応答がありませんでした。");
      });
      await mergeConversation({
        api: { merge },
        id: "c",
        controller: new BufferController({ notify }),
        refresh: async () => state,
      });
      expect(notify).not.toHaveBeenCalled();
    }
  });

  it("マージの API が失敗して読み直した状態が無ければ、サーバーの文をそのまま出す", async () => {
    const notify = vi.fn();
    const merge = vi.fn<ConversationApi["merge"]>(async () => {
      throw new Error("この会話はマージ承認の工程ではありません。");
    });
    await mergeConversation({
      api: { merge },
      id: "c",
      controller: new BufferController({ notify }),
      refresh: async () => null,
    });
    expect(notify).toHaveBeenCalledWith("この会話はマージ承認の工程ではありません。", "error");
  });

  it("PRマージの API が成功したら読み直し、失敗して読み直した prMerge があれば文を出さない", async () => {
    const notify = vi.fn();
    const refresh = vi.fn(async () => undefined);
    const prMerge = vi.fn<ConversationApi["prMerge"]>(async () => ({ result: "started" }));
    await prMergeConversation({
      api: { prMerge },
      id: "c",
      controller: new BufferController({ notify }),
      refresh,
    });
    expect(notify).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);

    prMerge.mockRejectedValueOnce(new Error("PR の操作の応答がありませんでした。"));
    await prMergeConversation({
      api: { prMerge },
      id: "c",
      controller: new BufferController({ notify }),
      refresh: async () => ({ state: "creating", number: null, reason: null, cause: null }),
    });
    expect(notify).not.toHaveBeenCalled();

    prMerge.mockRejectedValueOnce(new Error("この会話はマージ承認の工程ではありません。"));
    await prMergeConversation({
      api: { prMerge },
      id: "c",
      controller: new BufferController({ notify }),
      refresh: async () => null,
    });
    expect(notify).toHaveBeenCalledWith("この会話はマージ承認の工程ではありません。", "error");
  });
});

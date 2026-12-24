import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";
import { BufferController } from "../../buffer/controller";
import { mergedMessage, mergeConversation, openMergeConfirm } from "./merge-approval";
import type { ConversationApi } from "./types";

describe("マージ承認の画面の文と確認", () => {
  it("マージが済んだときの文に題名と既定ブランチを出し、閉じられなかった issue があれば番号を添える", () => {
    expect(mergedMessage("注文 CSV を直す", "main")).toBe(
      "注文 CSV を直す を main にマージしました",
    );
    expect(mergedMessage("注文 CSV を直す", "main", [13, 14])).toBe(
      "注文 CSV を直す を main にマージしました。issue #13、#14 を閉じられませんでした",
    );
  });

  it("確認のモーダルで y を押すとマージし、ほかのキーではやめる", () => {
    const controller = new BufferController();
    const confirm = vi.fn();
    expect(
      openMergeConfirm({ controller, title: "注文 CSV を直す", defaultBranch: "main", confirm }),
    ).toBe(true);
    const modal = controller.snapshot().modal!;
    render(<div>{modal.content}</div>);
    expect(
      screen.getByRole("dialog", { name: "「注文 CSV を直す」を main にマージしますか?" }),
    ).toBeVisible();
    modal.receiveKey({ key: "n", preventDefault() {} } as KeyboardEvent);
    expect(confirm).not.toHaveBeenCalled();
    expect(controller.snapshot().modal).toBeNull();

    openMergeConfirm({ controller, title: "注文 CSV を直す", defaultBranch: "main", confirm });
    controller.snapshot().modal!.receiveKey({ key: "y", preventDefault() {} } as KeyboardEvent);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(controller.snapshot().modal).toBeNull();
  });

  it("マージの結果に合わせて知らせ、コンフリクトと失敗はサーバーの文を出す", async () => {
    const notify = vi.fn();
    const controller = new BufferController({ notify });
    const refresh = vi.fn(async () => undefined);
    const merge = vi.fn<ConversationApi["merge"]>(async () => ({
      result: "merged",
      closedIssues: [12],
      failedIssues: [],
    }));
    const api: Pick<ConversationApi, "merge"> = { merge };
    await mergeConversation({
      api,
      id: "c",
      title: "注文 CSV を直す",
      defaultBranch: "main",
      controller,
      refresh,
    });
    expect(notify).toHaveBeenLastCalledWith("注文 CSV を直す を main にマージしました", "info");
    expect(refresh).toHaveBeenCalledTimes(1);

    merge.mockResolvedValueOnce({
      result: "conflict",
      message: "既定ブランチ main とコンフリクトしたので、マージを中止しました。",
    });
    await mergeConversation({ api, id: "c", title: "注文", defaultBranch: "main", controller });
    expect(notify).toHaveBeenLastCalledWith(
      "既定ブランチ main とコンフリクトしたので、マージを中止しました。",
      "error",
    );

    merge.mockRejectedValueOnce(new Error("マージできませんでした。git が失敗しました"));
    await mergeConversation({ api, id: "c", title: "注文", defaultBranch: "main", controller });
    expect(notify).toHaveBeenLastCalledWith("マージできませんでした。git が失敗しました", "error");
  });

  it("マージの応答が期限を過ぎても、読み直した状態がマージ中なら失敗を出さない", async () => {
    const notify = vi.fn();
    const controller = new BufferController({ notify });
    const merge = vi.fn<ConversationApi["merge"]>(async () => {
      throw new Error(
        "マージの応答がありませんでした。少し待ってから、一覧で結果を確かめてください。",
      );
    });
    await mergeConversation({
      api: { merge },
      id: "c",
      title: "注文",
      defaultBranch: "main",
      controller,
      refresh: async () => ({
        state: "merging",
        startedAt: 1000,
        phase: "pushing",
        issue: null,
      }),
    });
    expect(notify).not.toHaveBeenCalled();
  });

  it("マージの API が失敗して読み直した状態が失敗なら、失敗の文は通知せず状態の枠に任せる", async () => {
    const error = "マージできませんでした。既定ブランチ main を origin へ push できませんでした。";
    const merge = vi.fn<ConversationApi["merge"]>(async () => {
      throw new Error("マージの応答がありませんでした。");
    });
    const notify = vi.fn();
    await mergeConversation({
      api: { merge },
      id: "c",
      title: "注文",
      defaultBranch: "main",
      controller: new BufferController({ notify }),
      refresh: async () => ({ state: "failed" as const, error }),
    });
    expect(notify).not.toHaveBeenCalled();
  });

  it("マージの API が失敗して読み直した状態が無ければ、サーバーの文をそのまま出す", async () => {
    const notify = vi.fn();
    const merge = vi.fn<ConversationApi["merge"]>(async () => {
      throw new Error("この会話はマージ承認の工程ではありません。");
    });
    await mergeConversation({
      api: { merge },
      id: "c",
      title: "注文",
      defaultBranch: "main",
      controller: new BufferController({ notify }),
      refresh: async () => null,
    });
    expect(notify).toHaveBeenCalledWith("この会話はマージ承認の工程ではありません。", "error");
  });
});

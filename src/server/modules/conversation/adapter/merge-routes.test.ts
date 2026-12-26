import { Hono } from "hono";
import { err, ok } from "neverthrow";
import { describe, expect, it, vi } from "vite-plus/test";
import { createMergeHandler, createPrMergeHandler } from "./merge-routes";

function appWith(call: ReturnType<typeof vi.fn>) {
  const app = new Hono();
  app.post("/conversations/:id/merge", createMergeHandler({ runner: { call } as never }));
  app.post("/conversations/:id/pr-merge", createPrMergeHandler({ runner: { call } as never }));
  return app;
}

describe("マージの API のルート", () => {
  it("ランナーに 60 秒の期限でマージを頼み、列に並べた応答をそのまま返す", async () => {
    const call = vi.fn(async () => ok({ status: 200, body: { result: "queued", position: 2 } }));
    const response = await appWith(call).request("/conversations/c/merge", { method: "POST" });
    expect({
      status: response.status,
      body: await response.json(),
      call: call.mock.calls[0],
    }).toEqual({
      status: 200,
      body: { result: "queued", position: 2 },
      call: [
        "POST",
        "/conversations/c/merge",
        undefined,
        {
          missingRouteMessage: "ランナーを更新してから、マージしてください。",
          timeoutMs: 60_000,
          timeoutMessage:
            "マージの応答がありませんでした。少し待ってから、一覧で結果を確かめてください。",
        },
      ],
    });
  });

  it("409 や 500 のエラーをそのまま返し、読めない 200 の応答は 500 にする", async () => {
    const rejected = vi.fn(async () =>
      ok({
        status: 409,
        body: {
          error: { code: "conflict", message: "この会話はマージ承認の工程ではありません。" },
        },
      }),
    );
    const rejectedResponse = await appWith(rejected).request("/conversations/c/merge", {
      method: "POST",
    });
    expect({ status: rejectedResponse.status, body: await rejectedResponse.json() }).toEqual({
      status: 409,
      body: { error: { code: "conflict", message: "この会話はマージ承認の工程ではありません。" } },
    });

    const failed = vi.fn(async () =>
      ok({
        status: 500,
        body: {
          error: { code: "internal", message: "マージできませんでした。git が失敗しました" },
        },
      }),
    );
    const failedResponse = await appWith(failed).request("/conversations/c/merge", {
      method: "POST",
    });
    expect({ status: failedResponse.status, body: await failedResponse.json() }).toEqual({
      status: 500,
      body: { error: { code: "internal", message: "マージできませんでした。git が失敗しました" } },
    });

    const unexpected = vi.fn(async () =>
      ok({ status: 200, body: { result: "merged", closedIssues: [], failedIssues: [] } }),
    );
    const unexpectedResponse = await appWith(unexpected).request("/conversations/c/merge", {
      method: "POST",
    });
    expect({ status: unexpectedResponse.status, body: await unexpectedResponse.json() }).toEqual({
      status: 500,
      body: {
        error: {
          code: "internal",
          message: "マージできませんでした。応答を確認できませんでした。",
        },
      },
    });
  });

  it("ランナーにつながらないか期限を過ぎたときは、マージ用の文で 503 を返す", async () => {
    const call = vi.fn(async () =>
      err({
        code: "runner_unavailable",
        message: "マージの応答がありませんでした。少し待ってから、一覧で結果を確かめてください。",
      }),
    );
    const response = await appWith(call).request("/conversations/c/merge", { method: "POST" });
    expect({ status: response.status, body: await response.json() }).toEqual({
      status: 503,
      body: {
        error: {
          code: "runner_unavailable",
          message: "マージの応答がありませんでした。少し待ってから、一覧で結果を確かめてください。",
        },
      },
    });
  });

  it("PR のマージの操作をランナーに 60 秒の期限で頼み、開始と再開の応答をそのまま返す", async () => {
    const call = vi.fn(async () => ok({ status: 200, body: { result: "started" } }));
    const response = await appWith(call).request("/conversations/c/pr-merge", { method: "POST" });
    expect({
      status: response.status,
      body: await response.json(),
      call: call.mock.calls[0],
    }).toEqual({
      status: 200,
      body: { result: "started" },
      call: [
        "POST",
        "/conversations/c/pr-merge",
        undefined,
        {
          missingRouteMessage: "ランナーを更新してから、PR のマージを続けてください。",
          timeoutMs: 60_000,
          timeoutMessage:
            "PR の操作の応答がありませんでした。少し待ってから、一覧で結果を確かめてください。",
        },
      ],
    });
  });

  it("PR のマージの操作でランナーにつながらないか期限を過ぎたときは、PR の操作の文で 503 を返す", async () => {
    const call = vi.fn(async () =>
      err({
        code: "runner_unavailable",
        message:
          "PR の操作の応答がありませんでした。少し待ってから、一覧で結果を確かめてください。",
      }),
    );
    const response = await appWith(call).request("/conversations/c/pr-merge", { method: "POST" });
    expect({ status: response.status, body: await response.json() }).toEqual({
      status: 503,
      body: {
        error: {
          code: "runner_unavailable",
          message:
            "PR の操作の応答がありませんでした。少し待ってから、一覧で結果を確かめてください。",
        },
      },
    });
  });
});

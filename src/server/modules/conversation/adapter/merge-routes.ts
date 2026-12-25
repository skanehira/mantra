import type { Context } from "hono";
import {
  mergeConversationIpcResponseSchema,
  prMergeConversationIpcResponseSchema,
} from "../../../../shared/ipc";
import type { ConversationDependencies } from "../domain/ports";

const mergeTimeoutMessage =
  "マージの応答がありませんでした。少し待ってから、一覧で結果を確かめてください。";
const mergeTimeoutMs = 60_000;
const prMergeTimeoutMessage =
  "PR の操作の応答がありませんでした。少し待ってから、一覧で結果を確かめてください。";

export function createMergeHandler(deps: { runner: ConversationDependencies["runner"] }) {
  return async (c: Context): Promise<Response> => {
    const id = c.req.param("id") ?? "";
    const result = await deps.runner.call(
      "POST",
      `/conversations/${encodeURIComponent(id)}/merge`,
      undefined,
      {
        missingRouteMessage: "ランナーを更新してから、マージしてください。",
        timeoutMs: mergeTimeoutMs,
        timeoutMessage: mergeTimeoutMessage,
      },
    );
    if (result.isErr()) return Response.json({ error: result.error }, { status: 503 });
    const { status, body } = result.value;
    if (status === 200 && !mergeConversationIpcResponseSchema.safeParse(body).success)
      return Response.json(
        {
          error: {
            code: "internal",
            message: "マージできませんでした。応答を確認できませんでした。",
          },
        },
        { status: 500 },
      );
    return Response.json(body, { status });
  };
}

export function createPrMergeHandler(deps: { runner: ConversationDependencies["runner"] }) {
  return async (c: Context): Promise<Response> => {
    const id = c.req.param("id") ?? "";
    const result = await deps.runner.call(
      "POST",
      `/conversations/${encodeURIComponent(id)}/pr-merge`,
      undefined,
      {
        missingRouteMessage: "ランナーを更新してから、PR のマージを続けてください。",
        timeoutMs: mergeTimeoutMs,
        timeoutMessage: prMergeTimeoutMessage,
      },
    );
    if (result.isErr()) return Response.json({ error: result.error }, { status: 503 });
    const { status, body } = result.value;
    if (status === 200 && !prMergeConversationIpcResponseSchema.safeParse(body).success)
      return Response.json(
        {
          error: {
            code: "internal",
            message: "PR を出してマージを始められませんでした。応答を確認できませんでした。",
          },
        },
        { status: 500 },
      );
    return Response.json(body, { status });
  };
}

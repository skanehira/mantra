import type { InboxCard, InboxResponse } from "../../../shared/inbox/schema";
import type { ConversationStatus } from "../../../shared/activity/stage";
import type { BufferController } from "../../buffer/controller";
import type { ActionContext } from "../../buffer/keymap/registry";

export type CardActions = {
  withdrawConversation: (id: string, title: string, projectId: string) => void;
  deleteConversation: (id: string) => Promise<void>;
  setStatus?: (id: string, status: ConversationStatus) => Promise<unknown>;
};
export type MarkedCardMoveResult =
  | { key: string; ok: true }
  | { key: string; ok: false; message: string | null };
export async function moveMarkedCards(
  cards: readonly { key: string; id: string }[],
  status: ConversationStatus,
  setStatus: (id: string, status: ConversationStatus) => Promise<unknown>,
): Promise<MarkedCardMoveResult[]> {
  const results: MarkedCardMoveResult[] = [];
  for (const card of cards) {
    try {
      await setStatus(card.id, status);
      results.push({ key: card.key, ok: true });
    } catch (error) {
      results.push({
        key: card.key,
        ok: false,
        message: error instanceof Error && error.message ? error.message : null,
      });
    }
  }
  return results;
}

function findCard(
  data: InboxResponse | null,
  key: string | undefined,
): { card: InboxCard; column: string } | undefined {
  for (const column of data?.columns ?? []) {
    const card = column.cards.find((value) => value.key === key);
    if (card) return { card, column: column.name };
  }
  return undefined;
}

export function registerCardActions(
  controller: BufferController,
  options: {
    view: string;
    data: () => InboxResponse | null;
    actions: CardActions;
    refresh: () => Promise<void>;
    reload: () => Promise<void>;
    expand: () => Promise<void>;
  },
) {
  const { view, actions } = options;
  const current = (context: ActionContext) =>
    findCard(options.data(), controller.windowLines(context.window)[context.line]?.id);
  const removers = [
    controller.registerActionInterceptor("item.delete", {
      views: [view],
      run(context) {
        const found = current(context);
        if (!found) return true;
        const { card } = found;
        const title = card.title;
        if (card.sign === "done")
          controller.confirm(
            "「" + title + "」とそのスレッドを削除しますか? 取り消せません",
            context,
            async () => {
              await actions.deleteConversation(card.id);
              await options.reload();
            },
          );
        else actions.withdrawConversation(card.id, title, card.project.id);
        return true;
      },
    }),
    controller.registerActionInterceptor("board.expand", {
      views: [view],
      async run() {
        await options.expand();
        return true;
      },
    }),
  ];
  return () => removers.forEach((remove) => remove());
}

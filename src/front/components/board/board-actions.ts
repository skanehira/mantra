import type { InboxCard, InboxResponse } from "../../../shared/inbox/schema";
import type { BufferController } from "../../buffer/controller";
import type { ActionContext } from "../../buffer/keymap/registry";

export type CardActions = {
  closeConversation: (id: string, title: string, projectId: string) => void;
  deleteConversation: (id: string) => Promise<void>;
};

function findCard(data: InboxResponse | null, key: string | undefined): InboxCard | undefined {
  for (const column of data?.columns ?? []) {
    const card = column.cards.find((value) => value.key === key);
    if (card) return card;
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
        const card = current(context);
        if (!card) return true;
        const title = card.title.replace(/^会話: /, "");
        if (card.closedAt !== null)
          controller.confirm(
            "「" + title + "」とそのスレッドを削除しますか? 取り消せません",
            context,
            async () => {
              await actions.deleteConversation(card.id);
              await options.reload();
            },
          );
        else actions.closeConversation(card.id, title, card.project.id);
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

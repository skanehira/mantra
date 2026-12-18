import type { InboxCard, InboxResponse } from "../../../shared/inbox/schema";
import { firstKeys } from "../../buffer/hints";
import type { BufferController } from "../../buffer/controller";
import type { ActionContext } from "../../buffer/keymap/registry";

export type CardActions = {
  closeConversation: (id: string, title: string, projectId: string) => void;
};

function closedConversationNotice(controller: BufferController) {
  const list = firstKeys(controller.entries(), "normal", "conversation.list");
  const remove = firstKeys(controller.entries(), "normal", "item.delete");
  return (
    "閉じた会話です。" +
    (list && remove
      ? `消すときは、会話とスレッドの一覧 (${list}) で ${remove === "d d" ? "dd" : remove} を押します`
      : "")
  );
}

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
        if (card.closedAt !== null)
          controller.notify(closedConversationNotice(controller), "error");
        else actions.closeConversation(card.id, card.title.replace(/^会話: /, ""), card.project.id);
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

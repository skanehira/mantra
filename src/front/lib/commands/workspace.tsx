import type { ReactNode } from "react";
// oxlint-disable-next-line no-restricted-imports -- ネットワーク購読: 右に出ているあいだ、主のウィンドウに無い会話 (スレッド) の記録を購読する
import { useEffect } from "react";
import { collectCommands } from "../../../shared/conversation/commands";
import type { BufferController } from "../../buffer/controller";
import { isThreadRight, type RightView } from "../../buffer/right-window";
import { CommandList, commandListView } from "../../components/command/CommandList";
import { CommandWindow, commandView } from "../../components/command/CommandWindow";
import type { ConversationApi } from "../conversation/types";
import type { ConversationSession } from "../conversation/session";
import type { Schedule } from "../../components/working-line";

const sendNotice = "コマンドの表示からは送れません。会話の AI に指示を送ってください";

function Following({ follow, children }: { follow(this: void): () => void; children: ReactNode }) {
  useEffect(() => follow(), [follow]);
  return children;
}

export function createCommandWorkspace({
  controller,
  now,
  schedule,
  session,
  mainSession,
  follow,
  api,
}: {
  controller: BufferController;
  now(this: void): number;
  schedule: Schedule;
  session(this: void, id: string): ConversationSession | undefined;
  mainSession(this: void): { session: ConversationSession; parent: string } | undefined;
  follow(this: void, session: ConversationSession): () => void;
  api: Pick<ConversationApi, "stopBackgroundTask" | "backgroundTaskOutput">;
}) {
  const following = new Map<ConversationSession, () => () => void>();
  const followOf = (value: ConversationSession) => {
    const subscribe = following.get(value) ?? (() => follow(value));
    following.set(value, subscribe);
    return subscribe;
  };
  const open = (conversationId: string, commandId: string, parent: string) => {
    controller.openRight({ view: commandView, target: `${conversationId}/${commandId}`, parent });
  };
  const openList = () => {
    const right = controller.right.current;
    if (controller.snapshot().active === "right" && right && isThreadRight(right) && right.parent) {
      controller.openRight({ view: commandListView, target: right.target, parent: right.parent });
      return;
    }
    const main = mainSession();
    if (main)
      controller.openRight({
        view: commandListView,
        target: main.session.id,
        parent: main.parent,
      });
    else controller.notify("会話を開くと、コマンドの一覧を使えます。", "error");
  };
  const stopSelected = async () => {
    const right = controller.right.current;
    if (!right) return;
    let conversationId: string;
    let taskId: string;
    if (right.view === commandListView) {
      const id = controller.currentLine("right")?.id;
      if (!id?.startsWith("command:")) return;
      taskId = id.slice("command:".length);
      conversationId = right.target;
    } else if (right.view === commandView) {
      const split = right.target.indexOf("/");
      if (split <= 0) return;
      conversationId = right.target.slice(0, split);
      taskId = right.target.slice(split + 1);
    } else return;
    const value = session(conversationId);
    if (!value) return;
    const command = collectCommands(value.eventRecords()).find((entry) => entry.id === taskId);
    if (!command || (command.status !== "running" && command.status !== "unresponsive")) {
      controller.notify("このコマンドは止められません", "error");
      return;
    }
    try {
      await api.stopBackgroundTask(conversationId, taskId);
    } catch (error) {
      controller.notify(
        error instanceof Error ? error.message : "コマンドを止められませんでした",
        "error",
      );
    }
  };
  return {
    start() {
      const removers = [
        controller.actions.register({
          name: "command.list",
          label: "実行中のコマンドの一覧",
          group: "そのほか",
          where: "会話",
          requiresConversation: true,
          run: openList,
        }),
        controller.actions.register({
          name: "command.stop",
          label: "選んだコマンドを止める",
          group: "そのほか",
          where: "コマンドの一覧・コマンドの表示",
          views: [commandListView, commandView],
          run: stopSelected,
        }),
        ...["prompt.open", "stock.question", "stock.instruct"].map((name) =>
          controller.registerActionInterceptor(name, {
            views: [commandView],
            run: () => {
              controller.notify(sendNotice, "error");
              return true;
            },
          }),
        ),
      ];
      return () => removers.forEach((remove) => remove());
    },
    right(view: RightView): ReactNode | null {
      if (view.view === commandListView) {
        const value = session(view.target);
        const parent = view.parent ?? view.target;
        return value ? (
          <Following key={view.target} follow={followOf(value)}>
            <CommandList
              session={value}
              now={now}
              open={(command) => open(value.id, command.id, parent)}
            />
          </Following>
        ) : null;
      }
      if (view.view !== commandView) return null;
      const split = view.target.indexOf("/");
      const value = session(view.target.slice(0, split));
      const taskId = view.target.slice(split + 1);
      return value && split > 0 ? (
        <Following key={view.target} follow={followOf(value)}>
          <CommandWindow
            session={value}
            taskId={taskId}
            now={now}
            schedule={schedule}
            readOutput={(id) => api.backgroundTaskOutput(value.id, id)}
          />
        </Following>
      ) : null;
    },
  };
}

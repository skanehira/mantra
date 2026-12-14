import type { TabVisibility } from "./inbox-store";

type VisibilityTarget = { visibility(visible: boolean): void };

export function watchVisibility(
  tab: Pick<EventTarget, "addEventListener" | "removeEventListener"> & {
    readonly visibilityState: DocumentVisibilityState;
  },
  {
    conversations,
    notifications,
  }: { conversations: VisibilityTarget; notifications: VisibilityTarget },
): () => void {
  const report = () => {
    const visible = tab.visibilityState === "visible";
    conversations.visibility(visible);
    notifications.visibility(visible);
  };
  tab.addEventListener("visibilitychange", report);
  report();
  return () => tab.removeEventListener("visibilitychange", report);
}

export function tabVisibility(
  tab: Pick<EventTarget, "addEventListener" | "removeEventListener"> & {
    readonly visibilityState: DocumentVisibilityState;
  },
): TabVisibility {
  const visible = () => tab.visibilityState === "visible";
  return {
    visible,
    subscribe: (listener) => {
      const report = () => listener(visible());
      tab.addEventListener("visibilitychange", report);
      return () => tab.removeEventListener("visibilitychange", report);
    },
  };
}

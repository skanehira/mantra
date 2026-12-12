import { onTestFinished, vi } from "vite-plus/test";
import { serverMessageSchema, type ServerMessage } from "../../../shared/ws";
import { createWorkspaceApi } from "./api";
import { createWorkspaceStore, type WorkspaceDisplay } from "./store";

export async function workspaceTab(initial: "work" | "personal" | "other") {
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const { workspaceFixture } = await import("../../../test/workspace-fixture").finally(() =>
    canvas.mockRestore(),
  );
  const f = workspaceFixture();
  onTestFinished(() => f.close());
  const messages: ServerMessage[] = [];
  const client = {
    bufferedAmount: 0,
    send: (data: string) => messages.push(serverMessageSchema.parse(JSON.parse(data))),
    close: () => {},
  };
  f.hub.add(client);
  f.hub.receive(client, { op: "subscribe", topic: "inbox" });
  const requestApi: typeof fetch = async (path, init) => {
    if (typeof path !== "string") throw new Error("URL が必要です");
    return f.request(path, init);
  };
  const request = vi.fn(requestApi);
  const api = createWorkspaceApi(request);
  const list = vi.fn(() => api.list());
  const storage = new Map([["sukuna:workspace", f[initial]]]);
  const screens: (WorkspaceDisplay | null)[] = [];
  const store = createWorkspaceStore({
    api: { ...api, list },
    storage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    display: (screen) => screens.push(screen),
  });
  await store.open("/");
  return {
    ...f,
    requestApi,
    request,
    api,
    store,
    list,
    screens,
    selection: () => storage.get("sukuna:workspace"),
    deliver(this: void, tab = store) {
      const message = messages.shift();
      if (!message) throw new Error("所属変更の配信がありません");
      return tab.receive(message);
    },
  };
}

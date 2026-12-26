import { expect, it } from "vite-plus/test";
import { createRestoreSupervisor } from "./restore-supervisor";

function parent(options: {
  connected: boolean;
  failure?: Error | null;
  reply?: string;
  sent: unknown[];
}) {
  const listeners: ((message: unknown) => void)[] = [];
  return {
    connected: options.connected,
    send(message: { type: "restore" }, callback: (error: Error | null) => void) {
      options.sent.push(message);
      callback(options.failure ?? null);
      if (options.reply) for (const listener of listeners) listener({ type: options.reply });
      return true;
    },
    on(_event: "message", listener: (message: unknown) => void) {
      listeners.push(listener);
    },
  };
}

it.each([
  ["親が受け付けたら accepted を返す", "restore-accepted", "accepted"],
  ["親が断ったら denied を返す", "restore-denied", "denied"],
] as const)("親との IPC があれば復元の依頼を親へ送り、%s", async (_, reply, expected) => {
  const sent: unknown[] = [];
  const supervisor = createRestoreSupervisor(parent({ connected: true, reply, sent }));

  const accepted = await supervisor.request();

  expect({ accepted, sent }).toEqual({ accepted: expected, sent: [{ type: "restore" }] });
});

it("親へ送れなければ unavailable を返す", async () => {
  const sent: unknown[] = [];
  const supervisor = createRestoreSupervisor(
    parent({ connected: true, failure: new Error("channel closed"), sent }),
  );

  expect({ accepted: await supervisor.request(), sent }).toEqual({
    accepted: "unavailable",
    sent: [{ type: "restore" }],
  });
});

it("親とのつながりが切れていれば、復元の依頼を送らずに unavailable を返す", async () => {
  const sent: unknown[] = [];
  const supervisor = createRestoreSupervisor(parent({ connected: false, sent }));

  expect({ accepted: await supervisor.request(), sent }).toEqual({
    accepted: "unavailable",
    sent: [],
  });
});

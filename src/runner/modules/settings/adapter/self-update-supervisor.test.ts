import { expect, it } from "vite-plus/test";
import { createSelfUpdateSupervisor } from "./self-update-supervisor";

const request = { from: "1".repeat(40), target: "2".repeat(40) };

function parent(options: {
  connected: boolean;
  failure?: Error | null;
  reply?: string;
  sent: unknown[];
}) {
  const listeners: ((message: unknown) => void)[] = [];
  return {
    connected: options.connected,
    send(
      message: { type: "update"; from: string; target: string },
      callback: (error: Error | null) => void,
    ) {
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
  ["親が受け付けたら accepted を返す", "update-accepted", "accepted"],
  ["親が断ったら denied を返す", "update-denied", "denied"],
] as const)("親との IPC があれば更新の依頼を親へ送り、%s", async (_, reply, expected) => {
  const sent: unknown[] = [];
  const supervisor = createSelfUpdateSupervisor(parent({ connected: true, reply, sent }));

  const response = await supervisor.request(request);

  expect({ response, sent }).toEqual({
    response: expected,
    sent: [{ type: "update", ...request }],
  });
});

it("親へ送れなければ unavailable を返す", async () => {
  const sent: unknown[] = [];
  const supervisor = createSelfUpdateSupervisor(
    parent({ connected: true, failure: new Error("channel closed"), sent }),
  );

  expect({ response: await supervisor.request(request), sent }).toEqual({
    response: "unavailable",
    sent: [{ type: "update", ...request }],
  });
});

it("親とのつながりが切れていれば、更新の依頼を送らずに unavailable を返す", async () => {
  const sent: unknown[] = [];
  const supervisor = createSelfUpdateSupervisor(parent({ connected: false, sent }));

  expect({ response: await supervisor.request(request), sent }).toEqual({
    response: "unavailable",
    sent: [],
  });
});

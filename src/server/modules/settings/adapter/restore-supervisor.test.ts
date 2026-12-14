import { expect, it } from "vite-plus/test";
import { createRestoreSupervisor } from "./restore-supervisor";

it.each([
  ["親へ送れたら成功", null, true],
  ["親へ送れなければ失敗", new Error("channel closed"), false],
] as const)("親との IPC があれば復元の依頼を親へ送り、%sを返す", async (_, failure, expected) => {
  const sent: unknown[] = [];
  const supervisor = createRestoreSupervisor({
    connected: true,
    send(message, callback) {
      sent.push(message);
      callback(failure);
      return true;
    },
  });

  const accepted = await supervisor.request();

  expect({ accepted, sent }).toEqual({ accepted: expected, sent: [{ type: "restore" }] });
});

it("親とのつながりが切れていれば、復元の依頼を送らずに失敗を返す", async () => {
  const sent: unknown[] = [];
  const supervisor = createRestoreSupervisor({
    connected: false,
    send(message, callback) {
      sent.push(message);
      callback(null);
      return true;
    },
  });

  expect({ accepted: await supervisor.request(), sent }).toEqual({ accepted: false, sent: [] });
});

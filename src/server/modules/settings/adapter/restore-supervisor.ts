import type { RestoreSupervisor } from "../domain/ports";

export type RestoreResponse = "accepted" | "denied" | "unavailable";

type ParentChannel = {
  connected?: boolean;
  send?(message: { type: "restore" }, callback: (error: Error | null) => void): boolean;
  on?(event: "message", listener: (message: unknown) => void): unknown;
};

export function createRestoreSupervisor(parent: ParentChannel): RestoreSupervisor {
  let waiter: ((response: RestoreResponse) => void) | null = null;
  parent.on?.("message", (raw) => {
    const message = raw as { type?: string } | null;
    if (!waiter) return;
    if (message?.type === "restore-accepted") {
      const resolve = waiter;
      waiter = null;
      resolve("accepted");
    } else if (message?.type === "restore-denied") {
      const resolve = waiter;
      waiter = null;
      resolve("denied");
    }
  });
  return {
    request: () =>
      new Promise((resolve) => {
        if (parent.connected !== true || !parent.send) return resolve("unavailable");
        let settled = false;
        const finish = (response: RestoreResponse) => {
          if (settled) return;
          settled = true;
          if (waiter === finish) waiter = null;
          resolve(response);
        };
        waiter = finish;
        parent.send({ type: "restore" }, (error) => {
          if (error) finish("unavailable");
        });
      }),
  };
}

import type { SelfUpdateResponse, SelfUpdateSupervisor } from "../domain/self-update-ports";

export type { SelfUpdateResponse, SelfUpdateSupervisor };

type ParentChannel = {
  connected?: boolean;
  send?(
    message: { type: "update"; from: string; target: string },
    callback: (error: Error | null) => void,
  ): boolean;
  on?(event: "message", listener: (message: unknown) => void): unknown;
};

export function createSelfUpdateSupervisor(parent: ParentChannel): SelfUpdateSupervisor {
  let waiter: ((response: SelfUpdateResponse) => void) | null = null;
  parent.on?.("message", (raw) => {
    const message = raw as { type?: string } | null;
    if (!waiter) return;
    if (message?.type === "update-accepted") {
      const resolve = waiter;
      waiter = null;
      resolve("accepted");
    } else if (message?.type === "update-denied") {
      const resolve = waiter;
      waiter = null;
      resolve("denied");
    }
  });
  return {
    request: ({ from, target }) =>
      new Promise((resolve) => {
        if (parent.connected !== true || !parent.send) return resolve("unavailable");
        let settled = false;
        const finish = (response: SelfUpdateResponse) => {
          if (settled) return;
          settled = true;
          if (waiter === finish) waiter = null;
          resolve(response);
        };
        waiter = finish;
        parent.send({ type: "update", from, target }, (error) => {
          if (error) finish("unavailable");
        });
      }),
  };
}

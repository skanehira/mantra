import type { RestoreSupervisor } from "../domain/ports";

type ParentChannel = {
  connected?: boolean;
  send?(message: { type: "restore" }, callback: (error: Error | null) => void): boolean;
};

export function createRestoreSupervisor(parent: ParentChannel): RestoreSupervisor {
  return {
    request: () =>
      new Promise((resolve) => {
        if (parent.connected !== true || !parent.send) return resolve(false);
        parent.send({ type: "restore" }, (error) => resolve(!error));
      }),
  };
}

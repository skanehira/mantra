export const updateGateMessage =
  "アプリを更新しています。少し待ってから、もう一度操作してください。";
export const updateGateRetryMs = 60_000;

export type UpdateGateConflict = { code: "conflict"; message: string };

export type UpdateGate = {
  isActive(): boolean;
  tryAcquire(isIdle: () => boolean): boolean;
  release(): void;
};

export function createUpdateGate(): UpdateGate {
  let active = false;
  return {
    isActive: () => active,
    tryAcquire(isIdle) {
      if (active) return false;
      if (!isIdle()) return false;
      active = true;
      return true;
    },
    release() {
      active = false;
    },
  };
}

export function updateGateConflict(gate: UpdateGate | undefined): UpdateGateConflict | null {
  return gate?.isActive() ? { code: "conflict", message: updateGateMessage } : null;
}

const allowedPostPatterns = [
  /^\/conversations\/[^/]+\/stop$/,
  /^\/conversations\/[^/]+\/background-tasks\/[^/]+\/stop$/,
  /^\/conversations\/[^/]+\/messages\/[^/]+\/retract$/,
  /^\/conversations\/[^/]+\/messages\/[^/]+\/retract-record$/,
  /^\/conversations\/[^/]+\/release$/,
  /^\/conversations\/[^/]+\/release\/reserve$/,
  /^\/conversations\/[^/]+\/release\/complete$/,
  /^\/conversations\/[^/]+\/title$/,
  /^\/conversations\/[^/]+\/agent$/,
  /^\/stats\/aggregate$/,
  /^\/improvement-items\/[^/]+\/(?:adopt|reject)$/,
  /^\/projects\/[^/]+\/cli-sessions\/[^/]+\/[^/]+\/open$/,
  /^\/flow\/projects\/[^/]+\/stop$/,
];

export function allowedDuringUpdate(method: string, path: string): boolean {
  if (method !== "POST" && method !== "PUT" && method !== "PATCH" && method !== "DELETE")
    return true;
  return allowedPostPatterns.some((pattern) => pattern.test(path));
}

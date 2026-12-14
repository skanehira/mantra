import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: 配信とタブの見え方の購読、CodeMirror バッファに表示する行を同期する
import { useEffect } from "react";
import useSWR, { type Key } from "swr";
import type { BufferHandle } from "../../buffer/Buffer";
import type { LineInfo } from "../../buffer/line";
import type { ServerMessage } from "../../../shared/ws";
import type { TabVisibility } from "../../lib/inbox-store";

export type LifecycleFeed = (
  topic: string,
  receive: (message?: ServerMessage) => void,
  after?: number,
) => () => void;

export type LifecyclePoll = { clock: LifecycleClock; visibility: TabVisibility };
const pollInterval = 5000;

export function useLifecycleData<T>(
  key: Key,
  load: () => Promise<T>,
  subscribe: LifecycleFeed,
  topic: string,
  accepts: (message: ServerMessage) => boolean,
  sequence?: (data: T) => number,
  poll?: LifecyclePoll,
) {
  const { data, error, mutate } = useSWR(key, load, {
    dedupingInterval: 0,
    revalidateOnMount: true,
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const enabled = key !== null && (!sequence || data !== undefined);
  const after = data === undefined ? undefined : sequence?.(data);
  const clock = poll?.clock;
  const visibility = poll?.visibility;
  useEffect(() => {
    if (!enabled) return;
    let cancelPoll = () => {};
    let reading: Promise<unknown> | null = null;
    let stopped = false;
    const schedulePoll = () => {
      cancelPoll();
      cancelPoll = () => {};
      if (stopped || !clock || !visibility?.visible()) return;
      cancelPoll = clock.schedule(() => {
        cancelPoll = () => {};
        const waiting = reading;
        if (waiting === null) read();
        else
          void waiting.then(() => {
            if (reading === null) schedulePoll();
          });
      }, pollInterval);
    };
    const read = () => {
      const current: Promise<unknown> = mutate()
        .catch(() => {})
        .finally(() => {
          if (reading === current) reading = null;
        });
      reading = current;
      schedulePoll();
    };
    const unsubscribe = subscribe(
      topic,
      (message) => {
        if (!message || accepts(message)) read();
      },
      after,
    );
    const stopVisibility = visibility?.subscribe((visible) => {
      if (visible) read();
      else cancelPoll();
    });
    schedulePoll();
    return () => {
      stopped = true;
      unsubscribe();
      stopVisibility?.();
      cancelPoll();
    };
  }, [enabled, after, mutate, subscribe, topic, accepts, clock, visibility]);
  return { data, error: error as unknown, mutate };
}

export function useBufferLines(lines: LineInfo[]) {
  const current = useRef<{ handle: BufferHandle; lines: LineInfo[] } | null>(null);
  useEffect(() => {
    if (current.current && current.current.lines !== lines) {
      current.current.handle.replaceAll(lines);
      current.current.lines = lines;
    }
  }, [lines]);
  return (handle: BufferHandle) => {
    current.current = { handle, lines };
  };
}

export type LifecycleClock = {
  now(): number;
  schedule(callback: () => void, delay: number): () => void;
};

const elapsedInterval = 30_000;

export function useElapsedClock(clock: LifecycleClock) {
  const subscribe = useCallback(
    (callback: () => void) => {
      let cancel = clock.schedule(tick, elapsedInterval);
      function tick() {
        cancel = clock.schedule(tick, elapsedInterval);
        callback();
      }
      return () => cancel();
    },
    [clock],
  );
  const bucket = useSyncExternalStore(subscribe, () => Math.floor(clock.now() / elapsedInterval));
  return useMemo(() => clock.now(), [clock, bucket]);
}

export function inboxChanged(message: ServerMessage) {
  return message.type === "changed";
}

import { useMemo, useRef, useState, useSyncExternalStore } from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: 届いた記録と読み直した出力を CodeMirror の既存バッファへ dispatch し、2 秒ごとの読み直しのタイマーを閉じると止める
import { useEffect } from "react";
import { collectCommands, commandFirstLine } from "../../../shared/conversation/commands";
import type { BackgroundCommandOutput } from "../../../shared/conversation/api";
import { Buffer, type BufferHandle } from "../../buffer/Buffer";
import { Frame } from "../../buffer/Frame";
import type { LineInfo } from "../../buffer/line";
import type { ConversationSession } from "../../lib/conversation/session";
import {
  commandColumns,
  commandWindowLines,
  type CommandOutputDisplay,
} from "../../lib/commands/lines";
import { useTicks, type Schedule } from "../working-line";

export const commandView = "command";

export function CommandWindow({
  session,
  taskId,
  now,
  schedule,
  readOutput,
}: {
  session: ConversationSession;
  taskId: string;
  now(this: void): number;
  schedule: Schedule;
  readOutput(this: void, taskId: string): Promise<BackgroundCommandOutput>;
}) {
  const snapshot = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  const handle = useRef<BufferHandle | null>(null);
  const command = useMemo(
    () =>
      snapshot.data
        ? collectCommands(session.eventRecords()).find((value) => value.id === taskId)
        : undefined,
    [snapshot, session, taskId],
  );
  const [output, setOutput] = useState<CommandOutputDisplay>({
    loading: true,
    error: null,
    data: null,
  });
  const readRef = useRef(readOutput);
  readRef.current = readOutput;
  const request = useRef(0);
  const status = command?.status;
  const loaded = snapshot.data !== null;
  useEffect(() => {
    if (!loaded || status === undefined || status === "unknown") return;
    let active = true;
    let cancel: (() => void) | undefined;
    const run = async () => {
      const id = ++request.current;
      setOutput((previous) =>
        previous.data === null && previous.error === null
          ? { ...previous, loading: true }
          : previous,
      );
      try {
        const result = await readRef.current(taskId);
        if (!active || request.current !== id) return;
        setOutput({
          loading: false,
          error: null,
          data: {
            output: result.output,
            totalBytes: result.total_bytes,
            truncated: result.truncated,
          },
        });
      } catch (error) {
        if (!active || request.current !== id) return;
        setOutput((previous) => ({
          ...previous,
          loading: false,
          error: error instanceof Error ? error.message : "コマンドの出力を読み取れませんでした",
        }));
      }
      if (!active) return;
      if (status === "running" || status === "unresponsive")
        cancel = schedule(() => {
          void run();
        }, 2_000);
    };
    void run();
    return () => {
      active = false;
      request.current += 1;
      cancel?.();
    };
  }, [loaded, taskId, status, schedule]);
  const tick = useTicks(schedule, 30_000, Boolean(command));
  const currentNow = now();
  const lines = useMemo((): LineInfo[] => {
    if (!snapshot.data) return [{ kind: "skeleton", text: "読み込み中" }];
    if (!command) return [{ kind: "note", text: "このコマンドの記録が見つかりません。" }];
    return commandWindowLines(command, { now: currentNow, output });
  }, [snapshot.data, command, currentNow, output, tick]);
  const previous = useRef(lines);
  useEffect(() => {
    const target = handle.current;
    if (!target || previous.current === lines) return;
    const last = previous.current.length - 1;
    const cursor = session.controller.windowPosition("right")?.line;
    previous.current = lines;
    target.replaceAll(
      lines,
      cursor === last && lines.length > 0 ? { position: { line: lines.length - 1 } } : undefined,
    );
  });
  return (
    <Frame side="right" title={`コマンド: ${command ? commandFirstLine(command.command) : ""}`}>
      <Buffer
        side="right"
        viewName={commandView}
        lines={lines}
        columns={commandColumns}
        restorePosition={false}
        ready={snapshot.data !== null}
        onReady={(value) => {
          handle.current = value;
          previous.current = lines;
        }}
      />
    </Frame>
  );
}

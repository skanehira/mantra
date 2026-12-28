import { useMemo, useRef, useSyncExternalStore } from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: 届いた記録の行と移る先の記録を CodeMirror の既存バッファへ dispatch する
import { useEffect } from "react";
import { collectSubagents } from "../../../shared/conversation/subagents";
import { Buffer, type BufferHandle } from "../../buffer/Buffer";
import { Frame } from "../../buffer/Frame";
import { diffKeys } from "../../buffer/hints";
import type { LineInfo } from "../../buffer/line";
import type { ConversationSession } from "../../lib/conversation/session";
import { subagentColumns, subagentWindowLines } from "../../lib/subagent/lines";
import type { SubagentViewState } from "../../lib/subagent/view-state";
import { conversationDisplay } from "../../pages/conversation/tool-images";
import { useTicks, type Schedule } from "../working-line";

export const subagentView = "subagent";

function recordKey(agent: ReturnType<typeof collectSubagents>[number] | undefined): string {
  if (!agent) return "";
  let count = 0;
  let last = 0;
  for (const run of agent.runs) {
    const seqs = [run.start.seq, run.started?.seq, run.end?.seq, run.result?.seq, run.stop?.seq];
    count += run.records.length + seqs.length;
    for (const seq of seqs) if (seq !== undefined && seq > last) last = seq;
    for (const record of run.records) if (record.seq > last) last = record.seq;
  }
  return `${agent.runs.length}:${count}:${last}`;
}

export function SubagentWindow({
  session,
  agentId,
  state,
  now,
  schedule,
  openChild,
}: {
  session: ConversationSession;
  agentId: string;
  state: SubagentViewState;
  now(this: void): number;
  schedule: Schedule;
  openChild(this: void, agentId: string): void;
}) {
  const snapshot = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  const view = useSyncExternalStore(state.subscribe, state.snapshot, state.snapshot);
  const handle = useRef<BufferHandle | null>(null);
  const agent = useMemo(
    () =>
      snapshot.data
        ? collectSubagents(session.eventRecords()).find((value) => value.id === agentId)
        : undefined,
    [snapshot, session, agentId],
  );
  const tick = useTicks(
    schedule,
    30_000,
    agent?.runs.some((run) => run.status === "running") ?? false,
  );
  const { groups, results, diffs } = view;
  const { controller } = session;
  const bindings = useSyncExternalStore(controller.subscribe, controller.bindingSnapshot);
  const { openKey } = diffKeys(bindings, { controller, view: subagentView });
  useEffect(() => {
    if (!snapshot.data) return;
    for (const value of collectSubagents(session.eventRecords()))
      for (const run of value.runs) {
        const result = run.result;
        if (
          !run.end &&
          result &&
          result.payload.content === undefined &&
          !run.records.some((event) => event.type === "assistant_text")
        )
          void session
            .ensureResultContent(result.seq)
            .catch((error: unknown) =>
              session.controller.notify(
                error instanceof Error ? error.message : "結果を読み込めませんでした",
                "error",
              ),
            );
      }
  }, [snapshot, session]);
  const toggleResult = (seq: number): void | Promise<void> => {
    if (results.has(seq)) {
      state.toggleResult(seq);
      return;
    }
    const event = session
      .eventRecords()
      .find((entry) => entry.seq === seq && entry.type === "tool_result");
    if (event?.type === "tool_result" && event.payload.content !== undefined) {
      state.toggleResult(seq);
      return;
    }
    return session.ensureResultContent(seq).then(() => state.toggleResult(seq));
  };
  const lines = useMemo((): LineInfo[] => {
    if (!snapshot.data) return [{ kind: "skeleton", text: "読み込み中" }];
    if (!agent) return [{ kind: "note", text: "このサブエージェントの記録が見つかりません。" }];
    return subagentWindowLines(agent, {
      conversationId: session.id,
      cwd: snapshot.data.conversation.cwd,
      now: now(),
      openGroups: groups,
      openResults: results,
      openDiffs: diffs,
      openKey,
      toggleGroup: state.toggleGroup,
      toggleResult,
      openDiff: state.openDiff,
      openLaunch: openChild,
      openImages: (urls, index) => session.controller.openImageModal(urls, index),
    });
  }, [snapshot, agent, session, state, now, openChild, groups, results, diffs, openKey, tick]);
  const records = recordKey(agent);
  const previous = useRef(lines);
  const previousRecords = useRef(records);
  const place = (target: BufferHandle) => {
    const record = view.placement;
    if (!record) return;
    const index = target.findSeq(record.seq, record.seqLine) ?? target.findSeq(record.seq);
    if (index !== null) {
      state.place(undefined);
      target.jumpTo(index, { remember: false });
      return;
    }
    const group = previous.current.find((line) => line.seqs?.includes(record.seq));
    if (group?.seqs && !groups.has(group.seqs[0])) state.openGroup(group.seqs[0]);
    else state.place(undefined);
  };
  useEffect(() => {
    const target = handle.current;
    if (!target) return;
    const arrived = previousRecords.current !== records;
    previousRecords.current = records;
    if (previous.current !== lines) {
      previous.current = lines;
      target.replaceAll(lines, arrived ? { followTail: true } : undefined);
    }
    place(target);
  });
  return (
    <Frame side="right" title={`サブエージェント: ${agent?.description ?? ""}`}>
      <Buffer
        side="right"
        conversation
        viewName={subagentView}
        lines={lines}
        columns={subagentColumns}
        display={conversationDisplay(session.id)}
        followTail
        restorePosition={false}
        ready={snapshot.data !== null}
        onReady={(value) => {
          handle.current = value;
          previous.current = lines;
          previousRecords.current = records;
          place(value);
        }}
      />
    </Frame>
  );
}

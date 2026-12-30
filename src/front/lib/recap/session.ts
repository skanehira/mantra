import type { BufferHandle } from "../../buffer/Buffer";
import { canPlaceCursor } from "../../buffer/no-cursor";
import type { LineInfo } from "../../buffer/line";
import type { ConversationSession } from "../conversation/session";
import type { Event, Snapshot } from "../conversation/types";
import { eventLines, type ToolUseEvent } from "../conversation/lines";
import { findGroupLine } from "../../buffer/seq-index";
import type { RecapApi } from "./api";
import { openPosition } from "./open-position";
import {
  forgetOpening,
  ReadTracking,
  rememberOpening,
  type Opening,
  type TabStorage,
} from "./read-tracking";
export class RecapSession {
  private opening: Opening | null = null;
  private position: ReturnType<typeof openPosition> | null = null;
  private rememberedPrevious = false;
  private main: BufferHandle | null = null;
  private tracking: ReadTracking;
  private openingCursorRevision = 0;
  private selectedWhileLoading: { line: LineInfo; index: number; column: number } | null = null;
  private cancelCursor: (() => void) | null = null;
  readonly conversation: ConversationSession;
  private storage: TabStorage;
  constructor(
    conversation: ConversationSession,
    api: RecapApi,
    storage: TabStorage,
    schedule: (fn: () => void, ms: number) => () => void,
  ) {
    this.conversation = conversation;
    this.storage = storage;
    this.tracking = new ReadTracking(
      (body, keepalive) => api.read(conversation.id, body, keepalive),
      schedule,
    );
  }
  loaded(data: Snapshot, events: Event[]): void {
    if (this.opening) return;
    this.opening = rememberOpening(
      this.storage,
      this.conversation.id,
      data.conversation.lastReadSeq,
      data.conversation.lastPosition,
    );
    if (this.main && (this.main.cursorRevision?.() ?? 0) !== this.openingCursorRevision) {
      const cursor = this.conversation.controller.windowPosition("main");
      const line = this.conversation.controller.currentLine("main");
      if (cursor && line)
        this.selectedWhileLoading = { line, index: cursor.line, column: cursor.column };
    }
    const uses = new Map<string, ToolUseEvent>();
    for (const event of events)
      if (event.type === "tool_use") uses.set(event.payload.tool_use_id, event);
    this.position = openPosition(
      events,
      this.opening.lastReadSeq,
      data.conversation.runState === "working",
      (event) =>
        this.conversation.shownInBody(event.seq) &&
        (event.type === "question" ||
          (event.type === "permission_request" && event.seq === data.pendingPermission?.seq) ||
          eventLines(event, this.conversation.id, data.conversation.cwd, false, {
            use: event.type === "tool_result" ? uses.get(event.payload.tool_use_id) : undefined,
            follows: true,
          }).some(canPlaceCursor)),
    );
    this.conversation.unreadSeq = this.position.unreadSeq;
    if (this.main) this.conversation.bind(this.main);
  }
  bound(handle: BufferHandle): void {
    if (this.main !== handle) {
      this.main = handle;
      this.openingCursorRevision = handle.cursorRevision?.() ?? 0;
    }
    if (!this.position || !this.opening) return;
    const lines = this.conversation.bodyLines();
    const previous = this.findLine(this.opening.lastPosition, lines);
    const restoring = this.conversation.controller.options.restoringPosition;
    if (!restoring && !this.rememberedPrevious) {
      if (previous !== null) {
        handle.pushJump(
          previous,
          lines[previous].seqs && this.opening.lastPosition !== null
            ? { seq: this.opening.lastPosition }
            : undefined,
        );
        this.rememberedPrevious = true;
      } else if (
        this.opening.lastPosition !== null &&
        this.conversation.store.hasOlder &&
        (this.conversation.store.oldestSeq === null ||
          this.opening.lastPosition < this.conversation.store.oldestSeq)
      ) {
        handle.pushJump(0, { seq: this.opening.lastPosition });
        this.rememberedPrevious = true;
      }
    }
    const moved = this.selectedWhileLoading;
    this.selectedWhileLoading = null;
    const line = this.position.tail ? lines.length - 1 : this.findLine(this.position.seq, lines);
    if (moved) {
      const index = lines.findIndex((line) =>
        moved.line.id
          ? line.id === moved.line.id
          : line.seq === moved.line.seq &&
            line.seqLine === moved.line.seqLine &&
            line.kind === moved.line.kind &&
            line.text === moved.line.text,
      );
      handle.jumpTo(index >= 0 ? index : moved.index, { remember: false, column: moved.column });
    } else if (line !== null && line >= 0) {
      const topLine = lines[line - 1]?.kind === "separator" ? line - 1 : line;
      handle.jumpTo(line, {
        remember: false,
        ...(this.position.tail ? { end: true } : { topLine }),
      });
    }
    this.tracking.open(this.conversation.receivedThrough());
    this.tracking.cursor(this.cursorSeq());
  }
  private findLine(position: number | null, lines = this.conversation.bodyLines()): number | null {
    const seq = position === null ? null : this.conversation.bodySeqFrom(position);
    if (seq === null) return null;
    const found = lines.findIndex(
      (line) => line.seq === seq && line.seqs === undefined && canPlaceCursor(line),
    );
    return found >= 0 ? found : findGroupLine(lines, seq);
  }
  private cursorSeq(): number | null {
    return this.conversation.controller.currentLine("main")?.seq ?? null;
  }
  connect(): () => void {
    const controller = this.conversation.controller;
    let previousCursor = controller.windowPosition("main");
    let previousSeq = this.cursorSeq();
    if (this.main && this.opening) this.tracking.cursor(previousSeq);
    this.cancelCursor = controller.subscribe(() => {
      if (!this.main || !this.opening) return;
      const cursor = controller.windowPosition("main");
      if (!cursor) return;
      const seq = this.cursorSeq();
      const moved = cursor.line !== previousCursor?.line || cursor.column !== previousCursor.column;
      if (moved || seq !== previousSeq) this.tracking.cursor(seq);
      previousCursor = cursor;
      previousSeq = seq;
    });
    return () => {
      this.cancelCursor?.();
      this.cancelCursor = null;
      this.tracking.stopTimers();
      this.main = null;
    };
  }
  leave(): void {
    this.tracking.leave();
    forgetOpening(this.storage, this.conversation.id);
    this.opening = null;
    this.rememberedPrevious = false;
    this.position = null;
    this.selectedWhileLoading = null;
    this.conversation.unreadSeq = null;
  }
  pagehide(): void {
    this.tracking.leave();
  }
  visibility(visible: boolean): void {
    this.tracking.visibility(visible);
  }
  received(): void {
    if (!this.main || !this.opening) return;
    this.tracking.received(this.conversation.receivedThrough());
  }
  changed(): void {
    this.received();
  }
}

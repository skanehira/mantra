import type {
  Improvement,
  ImprovementFile,
  ImprovementItemView,
  ImprovementQuote,
  LastApply,
} from "../../../shared/api/improvements";
import {
  maxQuoteCharacters,
  maxQuoteLines,
  quoteCharacterCount,
} from "../../../shared/api/improvements";
import type { ImprovementView } from "../../../shared/settings/improvement";
import type { BufferSelection } from "../../buffer/selection";
import type { LineInfo } from "../../buffer/line";
import {
  adoptLabel,
  canOperateItem,
  commentLineWords,
  diffBinaryText,
  emptyMessage,
  failureText,
  fileBinaryText,
  fileChange,
  fileLoadingText,
  fileTooLargeText,
  fileViewNote,
  itemStateWords,
  menuDescriptions,
  rangeText,
  targetWords,
} from "../../lib/improvement-words";
import type { FileViewStatus } from "./file-view";

export type QuoteRow = {
  itemId: string;
  source: "diff" | "file";
  path: string;
  lineNo: number;
  text: string;
};

export type FileViewEntry = { status: FileViewStatus; file: ImprovementFile | null };

export type ImprovementBufferInput = {
  improvements: readonly Improvement[];
  lastApply: LastApply | null;
  lastApplyHidden: boolean;
  round: ImprovementView | null;
  formatTime: (at: number) => string;
  expanded: ReadonlySet<string>;
  fileViews: ReadonlyMap<string, FileViewEntry>;
  failureChatOpen: boolean;
  failureReplying: boolean;
  roundSending: boolean;
  retrySending: boolean;
  confirmStatus: "idle" | "confirming" | "sending";
};

export type ImprovementBufferView = {
  lines: LineInfo[];
  quoteRows: Map<string, QuoteRow>;
  lineItems: Map<string, string>;
  itemOrder: string[];
  improvementItems: Map<string, string[]>;
};

export function visibleItems(improvements: readonly Improvement[]) {
  return improvements
    .filter((improvement) => improvement.state !== "applied" && improvement.state !== "rejected")
    .map((improvement) => ({
      improvement,
      items: improvement.items.filter(
        (item) => item.state !== "applied" && item.state !== "rejected",
      ),
    }))
    .filter(({ items }) => items.length > 0);
}

export function improvementsSummary(improvements: readonly Improvement[]) {
  const visible = visibleItems(improvements);
  const files = new Set(visible.flatMap(({ items }) => items.map((item) => item.path)));
  const adopted = visible.flatMap(({ improvement, items }) =>
    items
      .filter((item) => item.state === "adopted")
      .map((item) => ({
        itemId: item.id,
        headCommit: improvement.headCommit,
        improvementId: improvement.id,
      })),
  );
  return { improvements: visible.length, files: files.size, adopted };
}

const FOLD_OVER = 25;
const FOLD_SHOWN = 10;

function menuLine(input: {
  id: string;
  group: string;
  name: string;
  description: string;
  action?: string;
  main?: boolean;
  danger?: boolean;
  done?: boolean;
  ariaLabel?: string;
  disabled?: boolean;
}): LineInfo {
  return {
    kind: "menu",
    text: `${input.name}  ${input.description}`,
    cols: [input.name, input.description],
    id: input.id,
    group: input.group,
    buttonRole: true,
    ...(input.action ? { action: input.action } : {}),
    ...(input.main ? { main: true } : {}),
    ...(input.danger ? { danger: true } : {}),
    ...(input.done ? { done: true } : {}),
    ...(input.ariaLabel ? { ariaLabel: input.ariaLabel } : {}),
    ...(input.disabled ? { disabled: true } : {}),
  };
}

function locationText(improvement: Improvement, target: ReturnType<typeof targetWords>) {
  if (improvement.source === "criteria") return target.note;
  return improvement.branch ? `${target.note} の ${improvement.branch} ブランチ` : target.note;
}

function roundProgressText(round: ImprovementView | null) {
  const progress = round?.state.progress ?? null;
  if (!progress || progress.total < 1) return { text: "◌ まとめています", progressBar: undefined };
  const done = Math.min(progress.done, progress.total);
  const percent = Math.floor((done * 10000) / progress.total) / 100;
  return {
    text: `◌ まとめています　${done} / ${progress.total} 件 · ${percent.toFixed(2)}%`,
    progressBar: percent,
  };
}

export function buildImprovementBuffer(input: ImprovementBufferInput): ImprovementBufferView {
  const {
    improvements,
    lastApply,
    lastApplyHidden,
    round,
    formatTime,
    expanded,
    fileViews,
    failureChatOpen,
    failureReplying,
    roundSending,
    retrySending,
    confirmStatus,
  } = input;
  const lines: LineInfo[] = [];
  const quoteRows = new Map<string, QuoteRow>();
  const lineItems = new Map<string, string>();
  const itemOrder: string[] = [];
  const improvementItems = new Map<string, string[]>();
  const visible = visibleItems(improvements);
  const summary = improvementsSummary(improvements);
  const adoptedCount = summary.adopted.length;
  const running = round?.state.running === true;
  const stopped = round !== null && !round.enabled;
  const lastStarted = round?.state.lastStartedAt
    ? formatTime(round.state.lastStartedAt)
    : "まだありません";

  lines.push({
    kind: "heading",
    text: `改善案　${summary.improvements} 件・${summary.files} ファイル${adoptedCount > 0 ? `　採用済み ${adoptedCount} 件` : ""}　最後にまとめた時刻: ${lastStarted}`,
    id: "header:title",
  });

  const applyName =
    adoptedCount >= 1 ? `採用した ${adoptedCount} 件を反映する` : "採用した変更を反映する";
  lines.push(
    menuLine({
      id: "header:apply",
      group: "header",
      name: applyName,
      description: menuDescriptions.apply,
      action: adoptedCount >= 1 && confirmStatus === "idle" ? "improvement.apply" : undefined,
      main: true,
      disabled: adoptedCount < 1 || confirmStatus !== "idle",
    }),
  );
  if (!running && !roundSending)
    lines.push(
      menuLine({
        id: "header:round",
        group: "header",
        name: "今すぐまとめる",
        description: menuDescriptions.round,
        action: "improvement.round",
      }),
    );
  lines.push(
    menuLine({
      id: "header:progress",
      group: "header",
      name: "進捗の詳細",
      description: menuDescriptions.progress,
      action: "improvement.progress",
    }),
  );

  lines.push({
    kind: "note",
    text: "番号を押して Enter で実行　v 選んで Space q 質問 / Space c 指示　K 変更の背景　i コメント　/ 検索",
    id: "header:guide",
  });

  if (running) {
    const work = roundProgressText(round);
    lines.push({
      kind: "text",
      text: work.text,
      tone: "doing",
      status: true,
      ...(work.progressBar !== undefined ? { progressBar: work.progressBar } : {}),
      id: "header:running",
    });
  }
  if (!running && stopped)
    lines.push({
      kind: "note",
      text: "改善を止めています。件数を入れると、その件数だけまとめます",
      id: "header:stopped",
    });
  if (!running && (round?.state.lastError || round?.state.retry)) {
    if (round.state.lastError) {
      lines.push({
        kind: "text",
        text: `最後の回の失敗: ${round.state.lastError}`,
        tone: "wait",
        id: "header:last-error",
      });
      lines.push({
        kind: "note",
        text: "次の回が始まると消えます",
        id: "header:last-error-note",
      });
    }
    if (round.state.retry) {
      lines.push({
        kind: "text",
        text: "作れなかった改善案があります",
        id: "header:retry-message",
      });
      if (!roundSending)
        lines.push(
          menuLine({
            id: "header:retry",
            group: "retry",
            name: "やり直す",
            description: menuDescriptions.retry,
            action: "improvement.retry",
            ariaLabel: "作れなかった改善案をやり直す",
          }),
        );
    }
  }

  if (lastApply && !lastApplyHidden) {
    if (lastApply.state === "applying") {
      lines.push({
        kind: "text",
        text: "◌ 反映しています",
        tone: "doing",
        status: true,
        id: "lastApply:applying",
      });
      lines.push({
        kind: "note",
        text: "終わると自動で読み直します",
        id: "lastApply:applying-note",
      });
    } else if (lastApply.state === "done" && lastApply.failures.length === 0) {
      lines.push({
        kind: "text",
        text: `${lastApply.appliedCount} 件の変更を反映しました`,
        tone: "done",
        id: "lastApply:done",
      });
      lines.push(
        menuLine({
          id: "lastApply:close",
          group: "lastApply",
          name: "閉じる",
          description: menuDescriptions.close,
          action: "improvement.close-apply",
        }),
      );
    } else if (lastApply.state === "failed") {
      lines.push({
        kind: "text",
        text: "前回の反映に失敗しました",
        tone: "wait",
        strong: true,
        id: "lastApply:failed",
      });
      lastApply.failures.forEach((failure, index) => {
        lines.push({
          kind: "text",
          text: `・${failureText(failure)}`,
          tone: "wait",
          id: `lastApply:failure:${index}`,
        });
      });
      lines.push(
        menuLine({
          id: "lastApply:retry",
          group: "lastApply",
          name: "もう一度反映する",
          description: menuDescriptions.retryApply,
          action: adoptedCount >= 1 && !retrySending ? "improvement.retry-apply" : undefined,
          disabled: adoptedCount < 1 || retrySending,
        }),
      );
      lines.push(
        menuLine({
          id: "lastApply:toggle-chat",
          group: "lastApply",
          name: failureChatOpen ? "AI との会話を閉じる" : "AI と直す",
          description: menuDescriptions.toggleChat,
          action: "improvement.toggle-chat",
        }),
      );
      lines.push(
        menuLine({
          id: "lastApply:close",
          group: "lastApply",
          name: "閉じる",
          description: menuDescriptions.close,
          action: "improvement.close-apply",
        }),
      );
      if (failureChatOpen) {
        for (const message of lastApply.messages) {
          lines.push({
            kind: "speaker",
            text: message.author === "developer" ? "あなた" : "AI",
            id: `failure:speaker:${message.id}`,
          });
          lines.push({
            kind: "text",
            text: formatTime(message.createdAt),
            tone: "muted",
            id: `failure:time:${message.id}`,
          });
          if (message.changedDiff)
            lines.push({
              kind: "text",
              text: "差分を変えました",
              tone: "done",
              id: `failure:changed:${message.id}`,
            });
          message.body.split("\n").forEach((text, index) => {
            lines.push({
              kind: "text",
              text,
              ...(message.failed ? { tone: "wait" as const } : {}),
              id: `failure:body:${message.id}:${index}`,
            });
          });
        }
        if (failureReplying)
          lines.push({
            kind: "text",
            text: "◌ AI が返信しています…",
            tone: "doing",
            status: true,
            id: "lastApply:replying",
          });
      }
    }
  }

  const conflicts = visible.flatMap(({ improvement, items }) =>
    items.filter((item) => item.conflictResolved).map((item) => ({ improvement, item })),
  );
  if (conflicts.length > 0) {
    lines.push({
      kind: "text",
      text: "コンフリクトを自動で直して提案しなおしました",
      tone: "wait",
      strong: true,
      id: "conflict:title",
    });
    for (const { improvement, item } of conflicts)
      lines.push({
        kind: "text",
        text: `${improvement.repository} の ${item.path} ${rangeText(item.range)}`,
        id: `conflict:item:${item.id}`,
      });
    lines.push({
      kind: "note",
      text: "ぶつかった箇所を含めた差分と、直した理由を変更背景に書いています。読んでから採用するか却下するかを選んでください",
      id: "conflict:note",
    });
  }

  if (visible.length === 0) {
    lines.push({
      kind: "text",
      strong: true,
      text: "反映していない改善案はありません",
      id: "empty:title",
    });
    lines.push({ kind: "note", text: emptyMessage(), id: "empty:note" });
  }

  const diffLinesFor = (item: ImprovementItemView) => {
    const all: {
      kind: "add" | "del" | "ctx";
      lineNo: number;
      text: string;
      sign: "+" | "-" | " ";
    }[] = [];
    for (const hunk of item.diff.hunks)
      for (const line of hunk.lines) {
        const lineNo =
          line.kind === "add"
            ? line.newNo
            : line.kind === "del"
              ? line.oldNo
              : (line.newNo ?? line.oldNo);
        if (lineNo === null || lineNo === undefined) continue;
        all.push({
          kind: line.kind,
          lineNo,
          text: line.text,
          sign: line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ",
        });
      }
    return all;
  };

  for (const [improvementIndex, { improvement, items }] of visible.entries()) {
    const target = targetWords(improvement);
    improvementItems.set(
      improvement.id,
      items.map((item) => item.id),
    );
    lines.push({
      kind: "heading",
      text: `改善案 ${improvementIndex + 1}`,
      id: `improvement:${improvement.id}:number`,
    });
    lines.push({
      kind: "text",
      strong: true,
      text: `${improvement.title}　変更 ${items.length} 件`,
      id: `improvement:${improvement.id}:title`,
    });
    lines.push({
      kind: "text",
      text: `${target.full}　${locationText(improvement, target)}`,
      id: `improvement:${improvement.id}:where`,
    });
    if (improvement.body)
      lines.push({
        kind: "text",
        text: improvement.body,
        id: `improvement:${improvement.id}:body`,
      });
    for (const item of items) {
      itemOrder.push(item.id);
      const headingId = `item:${item.id}`;
      const state = itemStateWords(item.state);
      lines.push({ kind: "text", text: "", id: `item-gap:${item.id}` });
      lines.push({
        kind: "text",
        strong: true,
        text: [
          item.path,
          fileChange(item.diff),
          state.text,
          ...(item.replying ? ["AI が返信しています"] : []),
          ...(item.loosensVerification ? ["検証を緩める変更を含む"] : []),
        ].join("　"),
        id: headingId,
      });
      lineItems.set(headingId, item.id);
      if (item.error)
        lines.push({
          kind: "text",
          text: item.error,
          tone: "wait",
          id: `item-error:${item.id}`,
        });
      const view = fileViews.get(item.id) ?? { status: "diff" as const, file: null };
      const showFile =
        view.file !== null &&
        (view.status === "file" || view.status === "loading" || view.status === "failed");
      const expandedItem = expanded.has(item.id);
      const pushFolded = (itemId: string, hidden: number, prefix: string) => {
        const id = `more:${prefix}:${itemId}`;
        lines.push({
          kind: "text",
          text: `残り ${hidden} 行 (Enter か zo で開く)`,
          id,
          action: "improvement.expand",
        });
        lineItems.set(id, itemId);
      };
      if (showFile && view.file) {
        const file = view.file;
        if (file.binary) {
          lines.push({
            kind: "text",
            text: fileBinaryText,
            alert: true,
            id: `file-binary:${item.id}`,
          });
        } else if (file.tooLarge) {
          lines.push({
            kind: "text",
            text: fileTooLargeText,
            alert: true,
            id: `file-large:${item.id}`,
          });
        } else {
          lines.push({
            kind: "note",
            text: fileViewNote(file.lines.length, item.diff.status === "deleted"),
            id: `file-note:${item.id}`,
          });
          const cut = file.lines.length > FOLD_OVER && !expandedItem;
          const shown = cut ? file.lines.slice(0, FOLD_SHOWN) : file.lines;
          shown.forEach((line, index) => {
            const sign = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
            const id = `file:${item.id}:${index}`;
            lines.push({
              kind: line.kind === "add" ? "add" : line.kind === "del" ? "del" : "code-wrap",
              text: `${line.lineNo} ${sign}${line.text}`,
              id,
            });
            quoteRows.set(id, {
              itemId: item.id,
              source: "file",
              path: item.path,
              lineNo: line.lineNo,
              text: line.text,
            });
            lineItems.set(id, item.id);
          });
          if (cut) pushFolded(item.id, file.lines.length - FOLD_SHOWN, "file");
        }
      } else if (item.diff.binary) {
        lines.push({
          kind: "text",
          text: diffBinaryText,
          id: `diff-binary:${item.id}`,
        });
      } else {
        const all = diffLinesFor(item);
        const cut = all.length > FOLD_OVER && !expandedItem;
        const shown = cut ? all.slice(0, FOLD_SHOWN) : all;
        shown.forEach((row, index) => {
          const id = `diff:${item.id}:${index}`;
          lines.push({
            kind: row.kind === "add" ? "add" : row.kind === "del" ? "del" : "code-wrap",
            text: `${row.lineNo} ${row.sign}${row.text}`,
            id,
          });
          quoteRows.set(id, {
            itemId: item.id,
            source: "diff",
            path: item.path,
            lineNo: row.lineNo,
            text: row.text,
          });
          lineItems.set(id, item.id);
        });
        if (cut) pushFolded(item.id, all.length - FOLD_SHOWN, "diff");
      }
      if (view.status === "loading")
        lines.push({
          kind: "note",
          text: fileLoadingText,
          status: true,
          id: `file-loading:${item.id}`,
        });
      const group = `item:${item.id}`;
      if (canOperateItem(item)) {
        const adopted = item.state === "adopted";
        lines.push(
          menuLine({
            id: `adopt:${item.id}`,
            group,
            name: adoptLabel(item),
            description: adopted ? menuDescriptions.unadopt : menuDescriptions.adopt,
            action: "improvement.adopt",
            main: true,
          }),
        );
        lines.push(
          menuLine({
            id: `reject:${item.id}`,
            group,
            name: "却下する",
            description: menuDescriptions.reject,
            action: "improvement.reject",
          }),
        );
      }
      const fileViewShown = view.status === "loading" || view.status === "file";
      if (fileViewShown)
        lines.push(
          menuLine({
            id: `back-to-diff:${item.id}`,
            group,
            name: "差分だけに戻す",
            description: menuDescriptions.backToDiff,
            action: "improvement.back-to-diff",
          }),
        );
      else if (canOperateItem(item))
        lines.push(
          menuLine({
            id: `view-file:${item.id}`,
            group,
            name: "ファイル全体を見る",
            description: menuDescriptions.viewFile,
            action: "improvement.view-file",
          }),
        );
      if (item.comments.length > 0 || item.replying) {
        const words = commentLineWords(item);
        const id = `comment:${item.id}`;
        lines.push({
          kind: "text",
          text: `${words.count}${words.state ? `　${words.state.text}` : ""}　Enter で開く`,
          ...(item.replying ? { tone: "doing" as const } : {}),
          status: true,
          id,
          action: "improvement.open-thread",
          clickable: true,
        });
        lineItems.set(id, item.id);
      }
    }
  }

  return {
    lines,
    quoteRows,
    lineItems,
    itemOrder,
    improvementItems,
  };
}

export type QuoteSelectionResult =
  | { ok: true; itemId: string; quote: ImprovementQuote }
  | { ok: false; reason: "not-quotable" | "limit" };

export function quoteFromSelection(input: {
  lines: readonly LineInfo[];
  quoteRows: ReadonlyMap<string, QuoteRow>;
  selection?: BufferSelection;
  cursorLine: number;
}): QuoteSelectionResult {
  const { lines, quoteRows, selection, cursorLine } = input;
  if (selection?.mode === "block") return { ok: false, reason: "not-quotable" };
  const cursor = lines[cursorLine];
  const cursorRow = cursor?.id ? quoteRows.get(cursor.id) : undefined;
  if (!cursorRow) return { ok: false, reason: "not-quotable" };
  const cursorItemId = cursorRow.itemId;
  let indices: number[];
  if (selection) {
    indices = [...new Set(selection.ranges.map((range) => range.line))]
      .filter((line) => line >= 0 && line < lines.length)
      .sort((a, b) => a - b);
  } else {
    indices = [cursorLine];
  }
  const rows = indices
    .map((index) => {
      const line = lines[index];
      if (!line?.id) return undefined;
      const row = quoteRows.get(line.id);
      return row && row.itemId === cursorItemId ? row : undefined;
    })
    .filter((row): row is QuoteRow => row !== undefined);
  if (rows.length === 0) return { ok: false, reason: "not-quotable" };
  const first = rows[0]!;
  const last = rows[rows.length - 1]!;
  const linesText = rows.map((row) => row.text);
  if (linesText.length > maxQuoteLines || quoteCharacterCount(linesText) > maxQuoteCharacters)
    return { ok: false, reason: "limit" };
  return {
    ok: true,
    itemId: cursorItemId,
    quote: {
      source: first.source,
      path: first.path,
      start: first.lineNo,
      end: last.lineNo,
      lines: linesText,
    },
  };
}

export function findQuoteRow(input: {
  lines: readonly LineInfo[];
  quoteRows: ReadonlyMap<string, QuoteRow>;
  itemId: string;
  quote: ImprovementQuote;
}): number | null {
  if (input.quote.source === "background") return null;
  const { lines, quoteRows, itemId, quote } = input;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line?.id) continue;
    const row = quoteRows.get(line.id);
    if (!row || row.itemId !== itemId || row.source !== quote.source) continue;
    if (row.lineNo !== quote.start || row.text !== quote.lines[0]) continue;
    let matched = true;
    for (let offset = 1; offset < quote.lines.length; offset++) {
      const next = lines[index + offset];
      const nextRow = next?.id ? quoteRows.get(next.id) : undefined;
      if (
        !nextRow ||
        nextRow.itemId !== itemId ||
        nextRow.source !== quote.source ||
        nextRow.text !== quote.lines[offset]
      ) {
        matched = false;
        break;
      }
    }
    if (matched) return index;
  }
  return null;
}

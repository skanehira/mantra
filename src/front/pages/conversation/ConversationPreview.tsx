import { useMemo, useRef, useState } from "react";
import { isSubagentRecord, SubagentOwners } from "../../../shared/conversation/subagents";
import { Buffer, type BufferHandle } from "../../buffer/Buffer";
import { BufferControllerContext } from "../../buffer/controller";
import type { LineInfo } from "../../buffer/line";
import {
  eventLines,
  groupedLines,
  historyToolLines,
  questionDisplayLines,
  retiredPermissionLine,
  retiredPermissionRequests,
  resultSummaryId,
  retractedMessageSeq,
} from "../../lib/conversation/lines";
import type { ResumePreview } from "../../lib/conversation/resume-api";
import { matchRanges } from "../../lib/conversation/search-picker";
import {
  emptyPreviewView,
  type PreviewFolds,
  type PreviewView,
} from "../../lib/conversation/types";
import { conversationDisplay } from "./tool-images";

type Folds = { groups: Set<number>; results: Set<number>; diffs: Set<number> };
type Block = { event: ResumePreview["events"][number]; lines: LineInfo[] };
const highlightable = new Set<LineInfo["kind"]>(["text", "ask"]);
const noHighlight = (lines: LineInfo[]): LineInfo[] =>
  lines.map((line) => ({ ...line, noHighlight: true as const }));

function withHighlights(lines: LineInfo[], terms: readonly string[] | undefined): LineInfo[] {
  if (!terms?.length) return lines;
  return lines.map((line) => {
    if (line.noHighlight || !highlightable.has(line.kind)) return line;
    const highlights = matchRanges(line.text, terms);
    return highlights.length ? { ...line, highlights } : line;
  });
}

function previewLines(
  preview: ResumePreview,
  open: Folds,
  toggle: (kind: keyof Folds, seq: number) => void,
): LineInfo[] {
  const id = preview.id ?? "";
  const owners = new SubagentOwners();
  const events = preview.events.filter((event) => !isSubagentRecord(event, owners.owner(event)));
  const retracted = new Set(events.map(retractedMessageSeq));
  const retiredPermissions = retiredPermissionRequests(events);
  const blocks: Block[] = [];
  const firstToolUses = new Map<string, Block>();
  let lastVisible: Block | undefined;
  for (const event of events) {
    let lines: LineInfo[];
    if (event.type === "tool_result") {
      const use = firstToolUses.get(event.payload.tool_use_id);
      const follows = use !== undefined && lastVisible === use;
      if (use?.event.type === "tool_use")
        use.lines = historyToolLines(use.event, id, preview.cwd, event);
      const expanded = open.results.has(event.seq);
      lines = noHighlight(
        eventLines(event, id, preview.cwd, expanded, {
          use: use?.event.type === "tool_use" ? use.event : undefined,
          follows,
        }).map((line) =>
          line.id === resultSummaryId(event.seq)
            ? { ...line, disclosure: expanded, open: () => toggle("results", event.seq) }
            : line,
        ),
      );
    } else if (event.type === "tool_use") {
      lines = noHighlight(historyToolLines(event, id, preview.cwd, null));
    } else if (event.type === "question") {
      lines = questionDisplayLines(event, {}, "retired", preview.id ?? undefined);
    } else if (event.type === "permission_request" && retiredPermissions.has(event.seq)) {
      lines = [retiredPermissionLine(event)];
    } else if (event.type === "diff") {
      lines = noHighlight(eventLines(event, id, preview.cwd));
      const summary = lines.at(-1);
      if (summary?.kind === "menu") {
        const expanded = open.diffs.has(event.seq);
        const rest = noHighlight(eventLines(event, id, preview.cwd, true).slice(lines.length - 1));
        lines = [
          ...lines.slice(0, -1),
          {
            kind: "tool",
            id: summary.id,
            seq: event.seq,
            text: expanded ? "▾ 残りの差分を隠す" : `▸ 残り ${rest.length} 行を表示`,
            disclosure: expanded,
            open: () => toggle("diffs", event.seq),
          },
          ...(expanded ? rest : []),
        ];
      }
    } else {
      lines = retracted.has(event.seq) ? [] : eventLines(event, id, preview.cwd);
    }
    const block = { event, lines };
    blocks.push(block);
    if (event.type === "tool_use" && !firstToolUses.has(event.payload.tool_use_id))
      firstToolUses.set(event.payload.tool_use_id, block);
    if (lines.length > 0) lastVisible = block;
  }
  return groupedLines(
    blocks,
    null,
    (seq) => open.groups.has(seq),
    (seq) => toggle("groups", seq),
  ).flatMap(({ lines }) =>
    lines.map((line) =>
      line.seqs && line.seq !== undefined
        ? { ...line, disclosure: open.groups.has(line.seq) }
        : line,
    ),
  );
}

function foldsOf(view: PreviewView): Folds {
  return {
    groups: new Set(view.folds.groups),
    results: new Set(view.folds.results),
    diffs: new Set(view.folds.diffs),
  };
}

function toggleList(list: readonly number[], seq: number): number[] {
  return list.includes(seq) ? list.filter((value) => value !== seq) : [...list, seq];
}

export function ConversationPreview({
  preview,
  loadContent,
  highlight,
  view,
  onViewChange,
  onTopLineChange,
}: {
  preview: ResumePreview;
  loadContent?: (seq: number) => Promise<string>;
  highlight?: readonly string[];
  view?: PreviewView;
  onViewChange?: (view: PreviewView) => void;
  onTopLineChange?: (topLine: number) => void;
}) {
  const handle = useRef<BufferHandle | null>(null);
  const contents = useRef(new Map<number, string>());
  const [localView, setLocalView] = useState<PreviewView>(() => view ?? emptyPreviewView());
  const current = view ?? localView;
  const viewRef = useRef(current);
  viewRef.current = current;
  const controlledRef = useRef(view !== undefined);
  controlledRef.current = view !== undefined;
  const onViewChangeRef = useRef(onViewChange);
  onViewChangeRef.current = onViewChange;
  const onTopLineChangeRef = useRef(onTopLineChange);
  onTopLineChangeRef.current = onTopLineChange;
  const previewRef = useRef(preview);
  previewRef.current = preview;
  const highlightRef = useRef(highlight);
  highlightRef.current = highlight;
  const loadContentRef = useRef(loadContent);
  loadContentRef.current = loadContent;

  const report = (next: PreviewView) => {
    viewRef.current = next;
    if (controlledRef.current) onViewChangeRef.current?.(next);
    else setLocalView(next);
  };
  const built = useRef<{
    preview: ResumePreview;
    view: PreviewView;
    highlightKey: string;
    lines: LineInfo[];
  } | null>(null);
  const highlightKey = JSON.stringify(highlight ?? []);
  const build = (target: PreviewView) => {
    const preview = previewRef.current;
    const terms = highlightRef.current;
    const key = JSON.stringify(terms ?? []);
    const cached = built.current;
    if (
      cached &&
      cached.preview === preview &&
      cached.view === target &&
      cached.highlightKey === key
    )
      return cached.lines;
    const lines = withHighlights(previewLines(preview, foldsOf(target), toggle), terms);
    built.current = { preview, view: target, highlightKey: key, lines };
    return lines;
  };
  function toggle(kind: keyof PreviewFolds, seq: number) {
    const base = viewRef.current;
    const opening = !base.folds[kind].includes(seq);
    if (kind === "results" && opening) {
      const event = previewRef.current.events.find((entry) => entry.seq === seq);
      if (event?.type === "tool_result" && event.payload.content === undefined) {
        const cached = contents.current.get(seq);
        if (cached !== undefined) {
          (event.payload as { content?: string }).content = cached;
        } else if (loadContentRef.current) {
          void loadContentRef
            .current(seq)
            .then((content) => {
              contents.current.set(seq, content);
              (event.payload as { content?: string }).content = content;
              const latest = viewRef.current;
              const next: PreviewView = {
                ...latest,
                folds: {
                  ...latest.folds,
                  results: latest.folds.results.includes(seq)
                    ? latest.folds.results
                    : [...latest.folds.results, seq],
                },
              };
              const lines = build(next);
              report(next);
              handle.current?.replaceAll(lines);
            })
            .catch(() => undefined);
          return;
        }
      }
    }
    const next: PreviewView = {
      ...base,
      folds: { ...base.folds, [kind]: toggleList(base.folds[kind], seq) },
    };
    const lines = build(next);
    report(next);
    handle.current?.replaceAll(lines);
  }

  const scrollHandler = useRef<(topLine: number) => void>(() => {});
  scrollHandler.current = (topLine) => {
    const latest = viewRef.current;
    if (latest.topLine === topLine) return;
    viewRef.current = { ...latest, topLine };
    onTopLineChangeRef.current?.(topLine);
  };

  const lines = useMemo(() => {
    const cached = built.current;
    if (
      cached &&
      cached.preview === preview &&
      cached.view === current &&
      cached.highlightKey === highlightKey
    )
      return cached.lines;
    return withHighlights(previewLines(preview, foldsOf(current), toggle), highlight);
  }, [preview, current, highlightKey]);
  const firstMatch = lines.findIndex((line) => line.highlights?.length);
  const startTopLine = current.topLine ?? undefined;
  const startLine =
    startTopLine === undefined && highlight?.length ? Math.max(0, firstMatch) : undefined;
  return (
    <BufferControllerContext.Provider value={null}>
      <Buffer
        side="main"
        conversation
        lines={lines}
        startLine={startLine}
        startTopLine={startTopLine}
        display={preview.id ? conversationDisplay(preview.id) : undefined}
        temporary
        restorePosition={false}
        onScroll={(topLine) => scrollHandler.current(topLine)}
        onReady={(buffer) => {
          handle.current = buffer;
        }}
      />
    </BufferControllerContext.Provider>
  );
}

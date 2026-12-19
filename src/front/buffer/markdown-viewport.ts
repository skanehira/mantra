import { markdown } from "../lib/files/markdown-syntax";
import { lineOfOffset, lineStartsOf } from "../lib/files/markdown-document";
import { Text } from "@codemirror/state";
import {
  renderedColumnContentWidths,
  type SyntaxNode,
  type TableMeasure,
} from "../lib/files/markdown-table";
import type { MarkdownFold } from "../lib/files/markdown-fold";

export type MarkdownChunkKind = "block" | "paragraph" | "code" | "table" | "list" | "fold";

export type MarkdownFence = { marker: string; info: string };

export type MarkdownChunk = {
  id: string;
  kind: MarkdownChunkKind;
  from: number;
  to: number;
  firstLine: number;
  lastLine: number;
  text?: string;
  fence?: MarkdownFence;
  contentFrom?: number;
  contentTo?: number;
  prefix?: string;
  hideTableHeader?: boolean;
  tableWidths?: readonly number[];
  orderedStart?: number;
  listStart?: number;
  folds?: readonly MarkdownFold[];
};

export const PARAGRAPH_CHUNK_LINES = 32;

type SourceNode = {
  name: string;
  from: number;
  to: number;
  firstChild: SourceNode | null;
  nextSibling: SourceNode | null;
};

function lineEnd(source: string, starts: readonly number[], line: number): number {
  return line + 1 < starts.length ? starts[line + 1] - 1 : source.length;
}

function nodeLines(node: { from: number; to: number }, starts: readonly number[]) {
  const firstLine = lineOfOffset(starts, node.from);
  const lastLine = lineOfOffset(starts, Math.max(node.from, node.to - 1));
  return { firstLine, lastLine };
}

function makeChunk(
  kind: MarkdownChunkKind,
  from: number,
  to: number,
  firstLine: number,
  lastLine: number,
): MarkdownChunk {
  return {
    id: `${kind}:${firstLine}:${lastLine}:${from}`,
    kind,
    from,
    to,
    firstLine,
    lastLine,
  };
}

function protectedLines(node: SourceNode, starts: readonly number[]): Set<number> {
  const lines = new Set<number>();
  const visit = (current: SourceNode) => {
    for (let child = current.firstChild; child; child = child.nextSibling) {
      const fromLine = lineOfOffset(starts, child.from);
      const toLine = lineOfOffset(starts, Math.max(child.from, child.to - 1));
      if (fromLine < toLine) {
        for (let line = fromLine + 1; line <= toLine; line++) lines.add(line);
      }
      visit(child);
    }
  };
  visit(node);
  return lines;
}

function splitParagraph(
  node: SourceNode,
  source: string,
  starts: readonly number[],
  maxLines: number,
): MarkdownChunk[] {
  const { firstLine, lastLine } = nodeLines(node, starts);
  if (lastLine - firstLine + 1 <= maxLines)
    return [
      makeChunk(
        "paragraph",
        starts[firstLine],
        lineEnd(source, starts, lastLine),
        firstLine,
        lastLine,
      ),
    ];
  const protectedSet = protectedLines(node, starts);
  const chunks: MarkdownChunk[] = [];
  let startLine = firstLine;
  while (startLine <= lastLine) {
    let endLine = Math.min(lastLine, startLine + maxLines - 1);
    while (endLine < lastLine && protectedSet.has(endLine + 1)) endLine += 1;
    chunks.push(
      makeChunk(
        "paragraph",
        starts[startLine],
        lineEnd(source, starts, endLine),
        startLine,
        endLine,
      ),
    );
    startLine = endLine + 1;
  }
  return chunks;
}

function splitFencedCode(
  node: SourceNode,
  source: string,
  starts: readonly number[],
  maxLines: number,
): MarkdownChunk[] {
  const { firstLine, lastLine } = nodeLines(node, starts);
  const lines = source.split("\n");
  const opening = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(lines[firstLine] ?? "");
  if (!opening) return [makeChunk("code", node.from, node.to, firstLine, lastLine)];
  const marker = opening[2];
  const info = opening[3].trim();
  if (info.split(/\s+/)[0]?.toLowerCase() === "mermaid")
    return [
      {
        ...makeChunk("code", node.from, node.to, firstLine, lastLine),
        fence: { marker, info },
      },
    ];
  const close = new RegExp(`^ {0,3}${marker[0] === "`" ? "`" : "~"}{${marker.length},}[ \\t]*$`);
  const closed = lastLine > firstLine && close.test(lines[lastLine] ?? "");
  const contentFirst = firstLine + 1;
  const contentLast = closed ? lastLine - 1 : lastLine;
  const contentCount = Math.max(0, contentLast - contentFirst + 1);
  if (contentCount <= maxLines)
    return [
      {
        ...makeChunk("code", node.from, node.to, firstLine, lastLine),
        fence: { marker, info },
        contentFrom: starts[contentFirst] ?? node.to,
        contentTo: contentLast >= contentFirst ? lineEnd(source, starts, contentLast) : node.to,
      },
    ];
  const chunks: MarkdownChunk[] = [];
  for (let line = contentFirst; line <= contentLast; line += maxLines) {
    const end = Math.min(contentLast, line + maxLines - 1);
    const contentFrom = starts[line];
    const contentTo = lineEnd(source, starts, end);
    chunks.push({
      id: `code:${line}:${end}`,
      kind: "code",
      from: contentFrom,
      to: contentTo,
      firstLine: line,
      lastLine: end,
      text: lines.slice(line, end + 1).join("\n"),
      fence: { marker, info },
      contentFrom,
      contentTo,
    });
  }
  return chunks;
}

function tableColumnWidths(
  tableLines: readonly string[],
  measure: TableMeasure | undefined,
): number[] {
  const text = tableLines.join("\n");
  const tree = markdown.parse(text);
  const root = tree.topNode as unknown as SourceNode;
  let table: SyntaxNode | null = null;
  for (let child = root.firstChild; child; child = child.nextSibling) {
    if (child.name === "Table") {
      table = child as unknown as SyntaxNode;
      break;
    }
  }
  if (!table) return [];
  return renderedColumnContentWidths(Text.of(tableLines), table, 0, measure);
}

function splitTable(
  node: SourceNode,
  source: string,
  starts: readonly number[],
  maxLines: number,
  measure?: TableMeasure,
): MarkdownChunk[] {
  const { firstLine, lastLine } = nodeLines(node, starts);
  const lines = source.split("\n");
  const tableLines = lines.slice(firstLine, lastLine + 1);
  const widths = tableColumnWidths(tableLines, measure);
  if (lastLine - firstLine + 1 <= maxLines)
    return [
      { ...makeChunk("table", node.from, node.to, firstLine, lastLine), tableWidths: widths },
    ];
  const header = lines[firstLine] ?? "";
  const delimiter = lines[firstLine + 1] ?? "";
  const bodyFirst = firstLine + 2;
  const rowsPerChunk = Math.max(1, maxLines);
  const chunks: MarkdownChunk[] = [];
  for (
    let rowStart = bodyFirst, index = 0;
    rowStart <= lastLine;
    rowStart += rowsPerChunk, index++
  ) {
    const rowEnd = Math.min(lastLine, rowStart + rowsPerChunk - 1);
    const from = starts[rowStart];
    const to = lineEnd(source, starts, rowEnd);
    if (index === 0) {
      chunks.push({
        ...makeChunk("table", starts[firstLine], to, firstLine, rowEnd),
        tableWidths: widths,
      });
    } else {
      chunks.push({
        id: `table:${rowStart}:${rowEnd}`,
        kind: "table",
        from,
        to,
        firstLine: rowStart,
        lastLine: rowEnd,
        prefix: `${header}\n${delimiter}\n`,
        hideTableHeader: true,
        tableWidths: widths,
      });
    }
  }
  return chunks;
}

function splitList(
  node: SourceNode,
  source: string,
  starts: readonly number[],
  maxLines: number,
): MarkdownChunk[] {
  const { firstLine, lastLine } = nodeLines(node, starts);
  const ordered = node.name === "OrderedList";
  const firstText = source.slice(starts[firstLine], lineEnd(source, starts, firstLine));
  const startNumber = ordered ? Number(/^ {0,3}(\d+)/.exec(firstText)?.[1]) || 1 : 1;
  const items: SourceNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling)
    if (child.name === "ListItem") items.push(child);
  if (lastLine - firstLine + 1 <= maxLines || items.length <= 1) {
    return [
      {
        ...makeChunk("list", node.from, node.to, firstLine, lastLine),
        ...(ordered ? { orderedStart: startNumber } : {}),
        listStart: firstLine,
      },
    ];
  }
  const chunks: MarkdownChunk[] = [];
  let current: SourceNode[] = [];
  let currentLines = 0;
  let startIndex = 0;
  const flush = (endIndex: number) => {
    if (!current.length) return;
    const first = current[0];
    const last = current[current.length - 1];
    const firstLineOfItem = lineOfOffset(starts, first.from);
    const lastLineOfItem = lineOfOffset(starts, Math.max(first.from, last.to - 1));
    const from = starts[firstLineOfItem];
    const to = lineEnd(source, starts, lastLineOfItem);
    chunks.push({
      id: `list:${firstLineOfItem}:${lastLineOfItem}:${from}`,
      kind: "list",
      from,
      to,
      firstLine: firstLineOfItem,
      lastLine: lastLineOfItem,
      ...(ordered ? { orderedStart: startNumber + startIndex } : {}),
      listStart: firstLine,
    });
    startIndex = endIndex;
    current = [];
    currentLines = 0;
  };
  items.forEach((item, index) => {
    const range = nodeLines(item, starts);
    const lines = range.lastLine - range.firstLine + 1;
    if (current.length && currentLines + lines > maxLines) flush(index);
    current.push(item);
    currentLines += lines;
  });
  flush(items.length);
  return chunks;
}

function splitParsed(
  source: string,
  maxLines: number,
  tableMeasure?: TableMeasure,
): MarkdownChunk[] {
  if (!source) return [];
  const starts = lineStartsOf(source);
  const tree = markdown.parse(source);
  const chunks: MarkdownChunk[] = [];
  const root = tree.topNode as unknown as SourceNode;
  for (let node = root.firstChild; node; node = node.nextSibling) {
    if (node.name === "Paragraph") {
      chunks.push(...splitParagraph(node, source, starts, maxLines));
      continue;
    }
    if (node.name === "FencedCode") {
      chunks.push(...splitFencedCode(node, source, starts, maxLines));
      continue;
    }
    if (node.name === "Table") {
      chunks.push(...splitTable(node, source, starts, maxLines, tableMeasure));
      continue;
    }
    if (node.name === "BulletList" || node.name === "OrderedList") {
      chunks.push(...splitList(node, source, starts, maxLines));
      continue;
    }
    const { firstLine, lastLine } = nodeLines(node, starts);
    chunks.push(makeChunk("block", node.from, node.to, firstLine, lastLine));
  }
  return chunks;
}

export function shiftChunks(
  chunks: readonly MarkdownChunk[],
  offsetDelta: number,
  lineDelta: number,
): MarkdownChunk[] {
  return chunks.map((chunk) => ({
    ...chunk,
    id: chunk.id.replace(
      /^(\w+):(\d+):(\d+)(?::(\d+))?$/,
      (_, kind: string, first: string, last: string, from: string | undefined) =>
        `${kind}:${Number(first) + lineDelta}:${Number(last) + lineDelta}${
          from === undefined ? "" : `:${Number(from) + offsetDelta}`
        }`,
    ),
    from: chunk.from + offsetDelta,
    to: chunk.to + offsetDelta,
    firstLine: chunk.firstLine + lineDelta,
    lastLine: chunk.lastLine + lineDelta,
    ...(chunk.contentFrom === undefined ? {} : { contentFrom: chunk.contentFrom + offsetDelta }),
    ...(chunk.contentTo === undefined ? {} : { contentTo: chunk.contentTo + offsetDelta }),
    ...(chunk.listStart === undefined ? {} : { listStart: chunk.listStart + lineDelta }),
  }));
}

export type MarkdownChunkLayout = {
  source: string;
  maxLines: number;
  foldsKey: string;
  definitions: string;
  tableVersion: string;
  chunks: MarkdownChunk[];
};

function foldSignature(folds: readonly MarkdownFold[] | undefined): string {
  if (!folds?.length) return "";
  return folds.map((fold) => `${fold.start}:${fold.heading}:${fold.end}:${fold.key}`).join("|");
}

function foldsCrossLine(folds: readonly MarkdownFold[] | undefined, line: number): boolean {
  return Boolean(folds?.some((fold) => fold.start < line && line <= fold.end));
}

function rebaseFolds(
  folds: readonly MarkdownFold[] | undefined,
  startLine: number,
  lineOffset: number,
): MarkdownFold[] | undefined {
  if (!folds?.length) return undefined;
  const mapped = folds
    .filter((fold) => fold.start >= startLine)
    .map((fold) => ({
      ...fold,
      start: fold.start - startLine + lineOffset,
      heading: fold.heading - startLine + lineOffset,
      end: fold.end - startLine + lineOffset,
    }));
  return mapped.length ? mapped : undefined;
}

function paragraphBlockFirstIndex(chunks: readonly MarkdownChunk[], index: number): number {
  let first = index;
  while (
    first > 0 &&
    chunks[first - 1]!.kind === "paragraph" &&
    chunks[first - 1]!.lastLine + 1 === chunks[first]!.firstLine
  )
    first -= 1;
  return first;
}

function sliceNormalTail(
  source: string,
  starts: readonly number[],
  cutLine: number,
  maxLines: number,
  folds: readonly MarkdownFold[] | undefined,
  tableMeasure?: TableMeasure,
): MarkdownChunk[] | null {
  const from = starts[cutLine];
  if (from === undefined || foldsCrossLine(folds, cutLine)) return null;
  const chunks = splitMarkdownChunks(source.slice(from), {
    maxLines,
    folds: rebaseFolds(folds, cutLine, 0),
    tableMeasure,
  });
  return shiftChunks(chunks, from, cutLine);
}

function sliceCodeTail(
  chunk: MarkdownChunk,
  source: string,
  starts: readonly number[],
  cutLine: number,
  maxLines: number,
  folds: readonly MarkdownFold[] | undefined,
  continuesCodeBlock: boolean,
): MarkdownChunk[] | null {
  if (!chunk.fence) return null;
  const opening = `${chunk.fence.marker}${chunk.fence.info}\n`;
  const from = starts[cutLine];
  if (from === undefined || foldsCrossLine(folds, cutLine)) return null;
  const synthetic = `${opening}${source.slice(from)}`;
  const chunks = splitMarkdownChunks(synthetic, {
    maxLines,
    folds: rebaseFolds(folds, cutLine, 1),
  });
  const first = chunks[0];
  if (!first || first.kind !== "code") return null;
  const offsetDelta = from - opening.length;
  const lineDelta = cutLine - 1;
  if (first.text !== undefined) return shiftChunks(chunks, offsetDelta, lineDelta);
  if (first.firstLine !== 0 || !continuesCodeBlock) return null;
  const syntheticLines = synthetic.split("\n");
  const marker = chunk.fence.marker;
  const close = new RegExp(`^ {0,3}${marker[0] === "`" ? "`" : "~"}{${marker.length},}[ \\t]*$`);
  const closed = first.lastLine > 0 && close.test(syntheticLines[first.lastLine] ?? "");
  const contentLast = closed ? first.lastLine - 1 : first.lastLine;
  if (contentLast <= 0) return null;
  const firstLine = cutLine;
  const lastLine = cutLine + contentLast - 1;
  if (lastLine >= starts.length) return null;
  const contentFrom = starts[firstLine];
  const contentTo = lineEnd(source, starts, lastLine);
  const codeChunk: MarkdownChunk = {
    id: `code:${firstLine}:${lastLine}`,
    kind: "code",
    from: contentFrom,
    to: contentTo,
    firstLine,
    lastLine,
    text: syntheticLines.slice(1, contentLast + 1).join("\n"),
    fence: chunk.fence,
    contentFrom,
    contentTo,
  };
  return [codeChunk, ...shiftChunks(chunks.slice(1), offsetDelta, lineDelta)];
}

function sliceTableTail(
  chunk: MarkdownChunk,
  source: string,
  starts: readonly number[],
  cutLine: number,
  maxLines: number,
  folds: readonly MarkdownFold[] | undefined,
  tableMeasure?: TableMeasure,
): MarkdownChunk[] | null {
  const prefix = chunk.prefix;
  if (!prefix) return null;
  const prefixLines = prefix.split("\n").length - 1;
  const from = starts[cutLine];
  if (from === undefined || foldsCrossLine(folds, cutLine)) return null;
  const chunks = splitMarkdownChunks(`${prefix}${source.slice(from)}`, {
    maxLines,
    folds: rebaseFolds(folds, cutLine, prefixLines),
    tableMeasure,
  });
  const lineDelta = cutLine - prefixLines;
  const offsetDelta = from - prefix.length;
  const result: MarkdownChunk[] = [];
  let consumedHeader = false;
  for (const item of chunks) {
    if (item.kind === "table" && !item.prefix) {
      if (consumedHeader || item.firstLine !== 0) return null;
      const rows = item.lastLine - prefixLines + 1;
      if (rows <= 0) return null;
      const firstLine = cutLine;
      const lastLine = cutLine + rows - 1;
      if (lastLine >= starts.length) return null;
      result.push({
        id: `table:${firstLine}:${lastLine}`,
        kind: "table",
        from: starts[firstLine],
        to: lineEnd(source, starts, lastLine),
        firstLine,
        lastLine,
        prefix,
        hideTableHeader: true,
        tableWidths: item.tableWidths,
      });
      consumedHeader = true;
      continue;
    }
    if (item.kind === "table" && !consumedHeader) return null;
    result.push(...shiftChunks([item], offsetDelta, lineDelta));
  }
  return consumedHeader ? result : null;
}

function sameFence(left: MarkdownFence | undefined, right: MarkdownFence | undefined): boolean {
  return (
    left === right ||
    (left !== undefined &&
      right !== undefined &&
      left.marker === right.marker &&
      left.info === right.info)
  );
}

function sameWidths(
  left: readonly number[] | undefined,
  right: readonly number[] | undefined,
): boolean {
  return (
    left === right ||
    (left !== undefined &&
      right !== undefined &&
      left.length === right.length &&
      left.every((value, index) => value === right[index]))
  );
}

function sameFolds(
  left: readonly MarkdownFold[] | undefined,
  right: readonly MarkdownFold[] | undefined,
): boolean {
  return (
    left === right ||
    (left !== undefined &&
      right !== undefined &&
      left.length === right.length &&
      left.every((fold, index) => {
        const other = right[index]!;
        return (
          fold.key === other.key &&
          fold.start === other.start &&
          fold.heading === other.heading &&
          fold.end === other.end &&
          fold.initial === other.initial &&
          fold.label === other.label &&
          fold.column === other.column
        );
      }))
  );
}

function sameChunk(left: MarkdownChunk, right: MarkdownChunk): boolean {
  return (
    left.id === right.id &&
    left.kind === right.kind &&
    left.from === right.from &&
    left.to === right.to &&
    left.firstLine === right.firstLine &&
    left.lastLine === right.lastLine &&
    left.text === right.text &&
    left.contentFrom === right.contentFrom &&
    left.contentTo === right.contentTo &&
    left.prefix === right.prefix &&
    left.hideTableHeader === right.hideTableHeader &&
    left.orderedStart === right.orderedStart &&
    left.listStart === right.listStart &&
    sameFence(left.fence, right.fence) &&
    sameWidths(left.tableWidths, right.tableWidths) &&
    sameFolds(left.folds, right.folds)
  );
}

function reuseUnchangedChunks(
  previous: readonly MarkdownChunk[],
  next: readonly MarkdownChunk[],
): MarkdownChunk[] {
  return next.map((chunk, index) => {
    const before = previous[index];
    return before && sameChunk(before, chunk) ? before : chunk;
  });
}

function appendParagraphTail(
  chunks: readonly MarkdownChunk[],
  index: number,
  source: string,
  starts: readonly number[],
  appended: string,
  maxLines: number,
  folds: readonly MarkdownFold[] | undefined,
  tableMeasure?: TableMeasure,
): MarkdownChunk[] | null {
  const chunk = chunks[index]!;
  const cutLine = chunk.firstLine;
  if (paragraphBlockFirstIndex(chunks, index) !== index) {
    if (/[*_`~[\]<>]/.test(appended)) return null;
    const sliced = sliceNormalTail(source, starts, cutLine, maxLines, folds, tableMeasure);
    if (!sliced?.length || sliced[0]!.kind !== "paragraph" || sliced[0]!.firstLine !== cutLine)
      return null;
    return sliced;
  }
  return sliceNormalTail(source, starts, cutLine, maxLines, folds, tableMeasure);
}

function commonPrefixLength(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let common = 0;
  while (common < limit && left.charCodeAt(common) === right.charCodeAt(common)) common += 1;
  return common;
}

function sliceCodeChunkTail(
  chunks: readonly MarkdownChunk[],
  index: number,
  source: string,
  starts: readonly number[],
  maxLines: number,
  folds: readonly MarkdownFold[] | undefined,
): MarkdownChunk[] | null {
  const chunk = chunks[index]!;
  const previousChunk = index > 0 ? chunks[index - 1] : undefined;
  const continuesCodeBlock =
    previousChunk?.kind === "code" &&
    previousChunk.text !== undefined &&
    previousChunk.lastLine + 1 === chunk.firstLine;
  return sliceCodeTail(chunk, source, starts, chunk.firstLine, maxLines, folds, continuesCodeBlock);
}

function appendListTail(
  chunk: MarkdownChunk,
  source: string,
  starts: readonly number[],
  maxLines: number,
  folds: readonly MarkdownFold[] | undefined,
  tableMeasure?: TableMeasure,
): MarkdownChunk[] | null {
  const cutLine = chunk.firstLine;
  const sliced = sliceNormalTail(source, starts, cutLine, maxLines, folds, tableMeasure);
  if (!sliced?.length) return null;
  const first = sliced[0]!;
  if (first.kind !== "list" || first.firstLine !== cutLine) return null;
  const listStart = chunk.listStart ?? cutLine;
  if (listStart >= cutLine) return sliced;
  const firstNodeStart = first.listStart;
  for (let at = 0; at < sliced.length; at += 1) {
    const item = sliced[at]!;
    if (item.kind !== "list" || item.listStart !== firstNodeStart) continue;
    const orderedStart =
      item.orderedStart !== undefined &&
      chunk.orderedStart !== undefined &&
      first.orderedStart !== undefined
        ? item.orderedStart + (chunk.orderedStart - first.orderedStart)
        : item.orderedStart;
    sliced[at] = {
      ...item,
      listStart,
      ...(orderedStart === undefined ? {} : { orderedStart }),
    };
  }
  return sliced;
}

export function updateMarkdownChunkLayout(
  previous: MarkdownChunkLayout | null,
  source: string,
  {
    maxLines = PARAGRAPH_CHUNK_LINES,
    folds,
    definitions = collectReferenceDefinitions(source),
    tableMeasure,
    tableVersion = "",
  }: {
    maxLines?: number;
    folds?: readonly MarkdownFold[];
    definitions?: string;
    tableMeasure?: TableMeasure;
    tableVersion?: string;
  } = {},
): MarkdownChunkLayout {
  const foldsKey = foldSignature(folds);
  const fresh = (): MarkdownChunkLayout => ({
    source,
    maxLines,
    foldsKey,
    definitions,
    tableVersion,
    chunks: splitMarkdownChunks(source, { maxLines, folds, tableMeasure }),
  });
  if (!previous || previous.maxLines !== maxLines) return fresh();
  if (previous.tableVersion !== tableVersion) {
    const next = fresh();
    return { ...next, chunks: reuseUnchangedChunks(previous.chunks, next.chunks) };
  }
  if (
    previous.source === source &&
    previous.foldsKey === foldsKey &&
    previous.definitions === definitions
  )
    return previous;
  if (
    previous.foldsKey !== foldsKey ||
    previous.definitions !== definitions ||
    !source ||
    !previous.chunks.length
  )
    return fresh();
  if (!source.startsWith(previous.source)) {
    const lastIndex = previous.chunks.length - 1;
    const lastChunk = previous.chunks[lastIndex]!;
    const starts = lineStartsOf(source);
    const common = commonPrefixLength(previous.source, source);
    if (
      lastChunk.kind === "code" &&
      lastChunk.fence &&
      lastChunk.text !== undefined &&
      starts[lastChunk.firstLine] !== undefined &&
      common >= starts[lastChunk.firstLine]
    ) {
      const tail = sliceCodeChunkTail(previous.chunks, lastIndex, source, starts, maxLines, folds);
      if (tail?.length) {
        return {
          source,
          maxLines,
          foldsKey,
          definitions,
          tableVersion,
          chunks: [
            ...previous.chunks.slice(0, lastIndex),
            ...reuseUnchangedChunks(previous.chunks.slice(lastIndex), tail),
          ],
        };
      }
    }
    const next = fresh();
    return { ...next, chunks: reuseUnchangedChunks(previous.chunks, next.chunks) };
  }
  const starts = lineStartsOf(source);
  const startIndex = previous.chunks.length - 1;
  const chunk = previous.chunks[startIndex]!;
  let tail: MarkdownChunk[] | null = null;
  if (chunk.kind === "code" && chunk.fence && chunk.text !== undefined) {
    if (starts[chunk.firstLine] === undefined) return fresh();
    tail = sliceCodeChunkTail(previous.chunks, startIndex, source, starts, maxLines, folds);
  } else if (chunk.prefix) {
    if (starts[chunk.firstLine] === undefined) return fresh();
    tail = sliceTableTail(chunk, source, starts, chunk.firstLine, maxLines, folds, tableMeasure);
  } else if (chunk.kind === "paragraph") {
    tail = appendParagraphTail(
      previous.chunks,
      startIndex,
      source,
      starts,
      source.slice(previous.source.length),
      maxLines,
      folds,
      tableMeasure,
    );
  } else if (chunk.kind === "list") {
    tail = appendListTail(chunk, source, starts, maxLines, folds, tableMeasure);
  } else {
    tail = sliceNormalTail(source, starts, chunk.firstLine, maxLines, folds, tableMeasure);
  }
  if (!tail) return fresh();
  const combined = [
    ...previous.chunks.slice(0, startIndex),
    ...reuseUnchangedChunks(previous.chunks.slice(startIndex), tail),
  ];
  if (chunk.kind === "table") {
    let tableFirst = startIndex;
    while (
      tableFirst > 0 &&
      previous.chunks[tableFirst]!.kind === "table" &&
      previous.chunks[tableFirst]!.prefix !== undefined
    )
      tableFirst -= 1;
    if (previous.chunks[tableFirst]?.kind !== "table") return fresh();
    let tableEnd = tableFirst + 1;
    while (
      tableEnd < combined.length &&
      combined[tableEnd]!.kind === "table" &&
      combined[tableEnd]!.prefix !== undefined
    )
      tableEnd += 1;
    const widths: number[] = [];
    for (let index = tableFirst; index < tableEnd; index += 1) {
      const values = combined[index]!.tableWidths ?? [];
      for (let column = 0; column < values.length; column += 1)
        widths[column] = Math.max(widths[column] ?? 1, values[column]!);
    }
    if (widths.length) {
      for (let index = tableFirst; index < tableEnd; index += 1) {
        const item = combined[index]!;
        const current = item.tableWidths ?? [];
        if (
          current.length === widths.length &&
          current.every((value, column) => value === widths[column])
        )
          continue;
        combined[index] = { ...item, tableWidths: widths };
      }
    }
  }
  return { source, maxLines, foldsKey, definitions, tableVersion, chunks: combined };
}

export function splitMarkdownChunks(
  source: string,
  {
    maxLines = PARAGRAPH_CHUNK_LINES,
    folds,
    tableMeasure,
  }: {
    maxLines?: number;
    folds?: readonly MarkdownFold[];
    tableMeasure?: TableMeasure;
  } = {},
): MarkdownChunk[] {
  if (!source) return [];
  if (!folds?.length) return splitParsed(source, maxLines, tableMeasure);
  const starts = lineStartsOf(source);
  const outer: MarkdownFold[] = [];
  for (const fold of [...folds].sort((left, right) => left.start - right.start)) {
    const last = outer.at(-1);
    if (last && fold.start <= last.end) continue;
    outer.push(fold);
  }
  const chunks: MarkdownChunk[] = [];
  const pushSegment = (fromLine: number, toLine: number) => {
    if (toLine < fromLine) return;
    const from = starts[fromLine];
    const to = lineEnd(source, starts, toLine);
    chunks.push(
      ...shiftChunks(splitParsed(source.slice(from, to), maxLines, tableMeasure), from, fromLine),
    );
  };
  let line = 0;
  for (const fold of outer) {
    if (line < fold.start) pushSegment(line, fold.start - 1);
    const from = starts[fold.start];
    const to = lineEnd(source, starts, fold.end);
    chunks.push({
      id: `fold:${fold.start}:${fold.end}:${from}`,
      kind: "fold",
      from,
      to,
      firstLine: fold.start,
      lastLine: fold.end,
      folds: folds
        .filter((item) => item.start >= fold.start && item.end <= fold.end)
        .map((item) => ({
          ...item,
          start: item.start - fold.start,
          heading: item.heading - fold.start,
          end: item.end - fold.start,
        })),
    });
    line = fold.end + 1;
  }
  if (line < starts.length) pushSegment(line, starts.length - 1);
  return chunks;
}

export function chunkMarkdown(chunk: MarkdownChunk, source: string): string {
  if (chunk.kind === "code" && chunk.fence && chunk.text !== undefined)
    return `${chunk.fence.marker}${chunk.fence.info}\n${chunk.text}\n${chunk.fence.marker}`;
  return source.slice(chunk.from, chunk.to);
}

export function chunkLineCount(chunk: MarkdownChunk): number {
  return chunk.lastLine - chunk.firstLine + 1;
}

export function estimateChunkHeight(
  chunk: MarkdownChunk,
  { lineHeight = 21, paragraphGap = 16 } = {},
): number {
  if (chunk.kind === "code") return chunkLineCount(chunk) * 18 + 32;
  if (chunk.kind === "paragraph") return chunkLineCount(chunk) * lineHeight + paragraphGap;
  if (chunk.kind === "table" || chunk.kind === "list") return chunkLineCount(chunk) * lineHeight;
  return chunkLineCount(chunk) * lineHeight + paragraphGap;
}

export function chunkOffsets(
  chunks: readonly MarkdownChunk[],
  heights: readonly number[],
): number[] {
  const offsets = [0];
  for (let index = 0; index < chunks.length; index++) {
    offsets.push(offsets[index] + (heights[index] ?? estimateChunkHeight(chunks[index])));
  }
  return offsets;
}

export type VisibleChunks = {
  start: number;
  end: number;
  top: number;
  bottom: number;
};

export function visibleChunks(
  chunks: readonly MarkdownChunk[],
  heights: readonly number[],
  scrollTop: number,
  viewportHeight: number,
  overscan = 400,
): VisibleChunks {
  if (!chunks.length) return { start: 0, end: 0, top: 0, bottom: 0 };
  const offsets = chunkOffsets(chunks, heights);
  const total = offsets[offsets.length - 1];
  const top = Math.max(0, scrollTop - overscan);
  const bottom = Math.min(total, scrollTop + viewportHeight + overscan);
  let start = 0;
  while (start < chunks.length && offsets[start + 1] <= top) start++;
  let end = start;
  while (end < chunks.length && offsets[end] < bottom) end++;
  return {
    start,
    end,
    top: offsets[start] ?? total,
    bottom: total - (offsets[end] ?? total),
  };
}

export function chunkAtOffset(chunks: readonly MarkdownChunk[], offset: number): number {
  if (!chunks.length || offset < chunks[0].from) return -1;
  let low = 0;
  let high = chunks.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (chunks[middle].from <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}

export function collectReferenceDefinitions(source: string): string {
  const definitions: string[] = [];
  for (const line of source.split("\n")) {
    if (/^ {0,3}\[[^\]\n]+\]:/.test(line)) definitions.push(line);
  }
  return definitions.join("\n");
}

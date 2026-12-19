import { useRef } from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: CodeMirror の既存バッファへ行と表示拡張を dispatch する
import { useEffect } from "react";
import type { Extension } from "@codemirror/state";
import { Buffer, type BufferHandle } from "../../buffer/Buffer";
import type { BufferMarks } from "../../buffer/marks";
import type { ColumnDef, LineInfo } from "../../buffer/line";
import type { BufferSide } from "../../buffer/theme";
import type { HtmlBufferOptions } from "../../buffer/Buffer";

export function FileBuffer({
  lines,
  columns,
  viewName,
  side = "main",
  posKey,
  startLine,
  display,
  marks,
  ready = true,
  html,
  onReady,
}: {
  lines: LineInfo[];
  columns?: ColumnDef[];
  viewName: string;
  side?: BufferSide;
  posKey?: string;
  startLine?: number;
  display?: Extension;
  marks?: BufferMarks;
  ready?: boolean;
  html?: HtmlBufferOptions | false;
  onReady?: (handle: BufferHandle) => void;
}) {
  const buffer = useRef<BufferHandle | null>(null);
  const previous = useRef(lines);
  const previousReady = useRef(ready);
  const previousDisplay = useRef(display);
  useEffect(() => {
    const handle = buffer.current;
    if (!handle) return;
    if (previous.current === lines && previousReady.current === ready) return;
    previous.current = lines;
    previousReady.current = ready;
    handle.replaceAll(lines, { ready });
  }, [lines, ready]);
  useEffect(() => {
    if (display === previousDisplay.current) return;
    previousDisplay.current = display;
    buffer.current?.setDisplay?.(display ?? []);
  }, [display]);
  return (
    <Buffer
      lines={lines}
      columns={columns}
      side={side}
      viewName={viewName}
      posKey={posKey}
      startLine={startLine}
      display={display}
      marks={marks}
      ready={ready}
      html={html}
      onReady={(handle) => {
        buffer.current = handle;
        previous.current = lines;
        previousReady.current = ready;
        previousDisplay.current = display;
        onReady?.(handle);
      }}
    />
  );
}

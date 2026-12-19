import { useCallback, useState } from "react";
import type { FoldStates, MarkdownFold } from "../lib/files/markdown-fold";
import type { ImageBase } from "../lib/files/markdown-images";
import { MarkdownBody } from "../components/MarkdownBody";

export { DiagramRenderer } from "../components/MarkdownBody";

export type MarkdownImages = {
  base: ImageBase | null;
  onSettled: () => void;
  onOpen: (urls: string[], index: number, kind?: "diagram") => void;
  failed: (url: string) => boolean;
  markFailed: (url: string) => void;
  windowHeight?: number;
};

const noImages: MarkdownImages = {
  base: null,
  onSettled: () => {},
  onOpen: () => {},
  failed: () => false,
  markFailed: () => {},
};

export function MarkdownInline({ source }: { source: string }) {
  return <MarkdownBody source={source} inline />;
}

export function MarkdownBlock({
  source,
  query = null,
  images,
  headings,
  states,
  toggle,
}: {
  source: string;
  query?: string | null;
  images?: MarkdownImages;
  headings?: Map<number, MarkdownFold>;
  states?: FoldStates;
  toggle?: (fold: MarkdownFold) => void;
}) {
  const [own] = useState<MarkdownImages>(() => {
    const failures = new Set<string>();
    return {
      ...noImages,
      failed: (url) => failures.has(url),
      markFailed: (url) => {
        failures.add(url);
      },
    };
  });
  const context = images ?? own;
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const markFailed = useCallback(
    (url: string) => {
      context.markFailed(url);
      setFailed((current) => (current.has(url) ? current : new Set(current).add(url)));
    },
    [context],
  );
  return (
    <div className="flex flex-col gap-1 py-0.5">
      <MarkdownBody
        source={source}
        variant="comment"
        base={context.base}
        query={query}
        headings={headings}
        foldStates={states ?? new Map()}
        onToggleFold={toggle}
        failed={failed}
        failedCheck={context.failed}
        markFailed={markFailed}
        onImageSettled={context.onSettled}
        imageActivation="doubleClick"
        windowHeight={context.windowHeight}
        onOpenImages={(list, index, kind) => {
          const urls = list.map((image) => image.url);
          if (kind === undefined) context.onOpen(urls, index);
          else context.onOpen(urls, index, kind);
        }}
      />
    </div>
  );
}

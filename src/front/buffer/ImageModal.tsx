import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { BufferController, ImageModal as ImageModalState } from "./controller";
import { resolveHints, type Hint } from "./hints";
import { isLocalVideoUrl } from "./image-item";
import { displayKeys } from "./keymap/notation";

type Size = { width: number; height: number };
export type DiagramLayout = Size & { scroll: boolean };

export function diagramLayout(natural: Size, area: Size): DiagramLayout {
  if (natural.width > area.width || natural.height > area.height)
    return { scroll: true, ...natural };
  const scale = Math.min(area.width / natural.width, area.height / natural.height);
  return { scroll: false, width: natural.width * scale, height: natural.height * scale };
}

const focusOnMount = (element: HTMLDivElement | null) => element?.focus();
const stepHints: Record<"image" | "diagram", Hint[]> = {
  image: [
    ["image.prev", "前の画像"],
    ["image.next", "次の画像"],
  ],
  diagram: [
    ["image.prev", "前の図"],
    ["image.next", "次の図"],
  ],
};
const moveActions: Record<"image" | "diagram", string[]> = {
  image: ["image.down", "image.up"],
  diagram: ["image.down", "image.up", "image.left", "image.right"],
};

function modalHints(
  controller: BufferController,
  count: number,
  kind: "image" | "diagram",
  scrollable: boolean,
): string {
  const entries = controller.entries();
  const keysOf = (action: string) =>
    entries.find(
      (entry) =>
        entry.context === "image-modal" &&
        entry.to !== null &&
        "action" in entry.to &&
        entry.to.action === action,
    )?.keys;
  const escCloses = entries.some(
    (entry) =>
      entry.context === "image-modal" &&
      entry.keys === "<Esc>" &&
      entry.to !== null &&
      "action" in entry.to &&
      entry.to.action === "image.close",
  );
  const moveKeys = moveActions[kind].flatMap((action) => {
    const keys = keysOf(action);
    return keys === undefined ? [] : [displayKeys(keys)];
  });
  const move: Hint[] = scrollable && moveKeys.length > 0 ? [[moveKeys.join(" / "), "動かす"]] : [];
  return [
    ...resolveHints(count > 1 ? stepHints[kind] : [], entries, controller.actions, "image-modal"),
    ...move,
    ...resolveHints(
      [[escCloses ? "Esc" : "image.close", "閉じる"]],
      entries,
      controller.actions,
      "image-modal",
    ),
  ]
    .map(([key, label]) => `${key} ${label}`)
    .join("　");
}

function ModalFrame({
  controller,
  name,
  hints,
  frameRef = focusOnMount,
  children,
}: {
  controller: BufferController;
  name: string;
  hints: string;
  frameRef?: (element: HTMLDivElement | null) => void;
  children: ReactNode;
}) {
  return (
    <div
      ref={frameRef}
      role="dialog"
      aria-label={name}
      tabIndex={-1}
      className="absolute inset-x-0 top-0 bottom-7 z-20 flex flex-col items-center justify-center gap-2 bg-ink/60 p-8 outline-none"
      onClick={(event) => {
        if (event.target === event.currentTarget) controller.closeImageModal();
      }}
    >
      <div className="flex max-w-full flex-wrap items-baseline justify-center gap-x-4 gap-y-1">
        <p className="shrink-0 whitespace-nowrap text-[13px] font-bold text-ground">{name}</p>
        <p className="min-w-0 text-center text-xs text-ground">{hints}</p>
      </div>
      {children}
    </div>
  );
}

export function ImageModal({
  controller,
  modal,
}: {
  controller: BufferController;
  modal: ImageModalState;
}) {
  return modal.kind === "diagram" ? (
    <DiagramModal
      key={`${modal.index}:${modal.urls[modal.index]}`}
      controller={controller}
      modal={modal}
    />
  ) : (
    <ImageModalView controller={controller} modal={modal} />
  );
}

function ImageModalView({
  controller,
  modal,
}: {
  controller: BufferController;
  modal: ImageModalState;
}) {
  const url = modal.urls[modal.index];
  const name = `画像 ${modal.index + 1} / ${modal.urls.length}`;
  const description = modal.descriptions?.[modal.index];
  const imageKey = `${modal.index}:${url}`;
  const [scroll, setScroll] = useState<{ key: string; scrollable: boolean } | null>(null);
  const scrollable = description !== undefined && scroll?.key === imageKey && scroll.scrollable;
  const [ground, setGround] = useState<HTMLDivElement | null>(null);
  const attachGround = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    setGround(element);
    element.focus();
  }, []);
  const reportScrollable = useCallback(
    (value: boolean) =>
      setScroll((current) =>
        current?.key === imageKey && current.scrollable === value
          ? current
          : { key: imageKey, scrollable: value },
      ),
    [imageKey],
  );
  return (
    <ModalFrame
      controller={controller}
      name={name}
      hints={modalHints(controller, modal.urls.length, "image", scrollable)}
      frameRef={attachGround}
    >
      <ImageBody
        key={imageKey}
        controller={controller}
        url={url}
        alt={name}
        description={description}
        ground={ground}
        onScrollableChange={reportScrollable}
      />
    </ModalFrame>
  );
}

function ImageBody({
  controller,
  url,
  alt,
  description,
  ground,
  onScrollableChange,
}: {
  controller: BufferController;
  url: string;
  alt: string;
  description: string | undefined;
  ground: HTMLDivElement | null;
  onScrollableChange: (scrollable: boolean) => void;
}) {
  const descriptionRef = useRef<HTMLParagraphElement | null>(null);
  const [limit, setLimit] = useState<number | null>(null);
  const [scrollable, setScrollable] = useState(false);
  const measure = useCallback(() => {
    const element = descriptionRef.current;
    const cap = ground && ground.clientHeight > 0 ? Math.floor(ground.clientHeight * 0.3) : 0;
    setLimit(cap > 0 ? cap : null);
    const next = element !== null && cap > 0 && element.scrollHeight > cap;
    setScrollable(next);
    onScrollableChange(next);
  }, [ground, onScrollableChange]);
  useLayoutEffect(() => {
    measure();
    const observer = new ResizeObserver(measure);
    if (ground) observer.observe(ground);
    if (descriptionRef.current) observer.observe(descriptionRef.current);
    return () => observer.disconnect();
  }, [ground, measure]);
  useLayoutEffect(() => {
    if (description === undefined || !scrollable) {
      controller.setModalScroller(null);
      return;
    }
    controller.setModalScroller(descriptionRef.current, true);
    return () => controller.setModalScroller(null);
  }, [controller, description, scrollable]);
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-2">
      <ModalImage url={url} alt={alt} />
      {description === undefined ? null : (
        <p
          ref={descriptionRef}
          className="w-full max-w-[48rem] shrink-0 overflow-x-hidden overflow-y-auto text-center text-[13px] text-ground [overflow-wrap:anywhere]"
          style={limit === null ? undefined : { maxHeight: `${limit}px` }}
        >
          {description}
        </p>
      )}
    </div>
  );
}

function ModalImage({ url, alt }: { url: string; alt: string }) {
  const [state, setState] = useState<"loading" | "loaded" | "missing">("loading");
  if (state === "missing") return <p className="text-[13px] text-ground">画像が見つかりません</p>;
  const className = `min-h-0 max-h-full max-w-full shrink rounded border border-line object-contain ${state === "loading" ? "invisible absolute" : ""}`;
  const referrerPolicy = /^https?:\/\//i.test(url) ? ("no-referrer" as const) : undefined;
  return (
    <>
      {state === "loading" ? <p className="text-[13px] text-ground">読み込み中</p> : null}
      {isLocalVideoUrl(url) ? (
        <video
          src={url}
          aria-label={alt}
          controls
          autoPlay
          loop
          muted
          playsInline
          preload="metadata"
          onLoadedMetadata={() => setState("loaded")}
          onError={() => setState("missing")}
          className={className}
        />
      ) : (
        <img
          src={url}
          alt={alt}
          referrerPolicy={referrerPolicy}
          onLoad={() => setState("loaded")}
          onError={() => setState("missing")}
          className={className}
        />
      )}
    </>
  );
}

type DiagramState =
  | { phase: "loading" }
  | { phase: "failed" }
  | { phase: "shown"; natural: Size; area: Size };

const px = (size: Size) => ({ width: `${size.width}px`, height: `${size.height}px` });

function DiagramModal({
  controller,
  modal,
}: {
  controller: BufferController;
  modal: ImageModalState;
}) {
  const name = `図 ${modal.index + 1} / ${modal.urls.length}`;
  const url = modal.urls[modal.index];
  const [state, setState] = useState<DiagramState>({ phase: "loading" });
  const area = useRef<HTMLDivElement | null>(null);
  let scroll = false;
  let body: ReactNode;
  if (state.phase === "failed")
    body = <p className="text-[13px] text-ground">図を出せませんでした</p>;
  else if (state.phase === "loading")
    body = (
      <div ref={area} className="relative min-h-0 w-full flex-1">
        <img
          src={url}
          alt={name}
          className="invisible absolute"
          onLoad={(event) => {
            const natural = {
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            };
            const shown = {
              width: area.current?.clientWidth ?? 0,
              height: area.current?.clientHeight ?? 0,
            };
            setState({ phase: "shown", natural, area: shown });
          }}
          onError={() => setState({ phase: "failed" })}
        />
      </div>
    );
  else {
    const layout = diagramLayout(state.natural, state.area);
    scroll = layout.scroll;
    body = layout.scroll ? (
      <div
        ref={(element) => {
          controller.setModalScroller(element);
          return () => controller.setModalScroller(null);
        }}
        className="overflow-auto rounded border border-line bg-ground"
        style={px(state.area)}
      >
        <img src={url} alt={name} className="mx-auto block max-w-none" style={px(state.natural)} />
      </div>
    ) : (
      <img
        src={url}
        alt={name}
        className="rounded border border-line bg-ground"
        style={px(layout)}
      />
    );
  }
  return (
    <ModalFrame
      controller={controller}
      name={name}
      hints={modalHints(controller, modal.urls.length, "diagram", scroll)}
    >
      {body}
    </ModalFrame>
  );
}

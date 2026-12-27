import { Facet } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

export const IMAGE_FRAME = "cm-image-frame";
const IMAGE_LOADING = "cm-image-loading";
const IMAGE_MISSING = "cm-image-missing";
const VIDEO_PATH = /\.(?:webm|mp4)$/i;
const WEB = /^https?:\/\//i;

export const EXTERNAL_VIDEO_MESSAGE = "外部の動画は再生できません";

export type FramedImage = { url: string; alt: string };
export type FramedMedia = HTMLImageElement | HTMLVideoElement;

export const imageResized = Facet.define<(view: EditorView) => () => void>();

export function beginResize(view: EditorView): () => void {
  const finishes = view.state.facet(imageResized).map((capture) => capture(view));
  return () => {
    for (const finish of finishes) finish();
  };
}

export function isLocalVideoUrl(url: string): boolean {
  if (WEB.test(url)) return false;
  let parsed: URL;
  try {
    parsed = new URL(url, "http://localhost");
  } catch {
    return false;
  }
  if (!parsed.pathname.startsWith("/api/")) return false;
  const path = parsed.searchParams.get("path");
  return path !== null && VIDEO_PATH.test(path);
}

export function isExternalVideoUrl(url: string): boolean {
  if (!WEB.test(url)) return false;
  try {
    return VIDEO_PATH.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

function messageText(document: Document, text: string): HTMLElement {
  const message = document.createElement("span");
  message.textContent = text;
  return message;
}

function messageFrame(document: Document, text: string): HTMLElement {
  const item = document.createElement("span");
  item.className = `${IMAGE_FRAME} ${IMAGE_MISSING}`;
  item.append(messageText(document, text));
  return item;
}

export function missingFrame(document: Document): HTMLElement {
  return messageFrame(document, "画像が見つかりません");
}

export function externalVideoFrame(document: Document): HTMLElement {
  return messageFrame(document, EXTERNAL_VIDEO_MESSAGE);
}

export function imageFrame(
  document: Document,
  { url, alt }: FramedImage,
  settled: (media: FramedMedia | null) => void,
  beforeResize?: () => () => void,
): HTMLElement {
  if (isExternalVideoUrl(url)) {
    settled(null);
    return externalVideoFrame(document);
  }
  const item = document.createElement("span");
  item.className = `${IMAGE_FRAME} ${IMAGE_LOADING}`;
  const video = isLocalVideoUrl(url);
  const media: FramedMedia = video
    ? document.createElement("video")
    : document.createElement("img");
  if (video) {
    const player = media as HTMLVideoElement;
    player.autoplay = true;
    player.loop = true;
    player.muted = true;
    player.playsInline = true;
  } else {
    (media as HTMLImageElement).alt = alt;
  }
  if (!video && WEB.test(url)) media.setAttribute("referrerpolicy", "no-referrer");
  media.addEventListener(
    video ? "loadedmetadata" : "load",
    () => {
      const finish = beforeResize?.();
      item.classList.remove(IMAGE_LOADING);
      settled(media);
      finish?.();
    },
    { once: true },
  );
  media.addEventListener(
    "error",
    () => {
      const finish = beforeResize?.();
      media.replaceWith(messageText(document, "画像が見つかりません"));
      item.classList.remove(IMAGE_LOADING);
      item.classList.add(IMAGE_MISSING);
      settled(null);
      finish?.();
    },
    { once: true },
  );
  media.src = url;
  item.append(media);
  return item;
}

export const imageFrameTheme = {
  [`.${IMAGE_FRAME}`]: {
    display: "inline-block",
    position: "relative",
    verticalAlign: "top",
    marginRight: "8px",
    border: "1px solid var(--color-line)",
    borderRadius: "6px",
    overflow: "hidden",
    lineHeight: "0",
    cursor: "pointer",
  },
  [`.${IMAGE_FRAME}:last-of-type`]: { marginRight: "16px" },
  [`.${IMAGE_FRAME} > img, .${IMAGE_FRAME} > video`]: {
    display: "block",
    maxWidth: "calc(100cqw - 18px - var(--image-indent, 0px))",
    maxHeight: "16rem",
    objectFit: "contain",
  },
  [`.${IMAGE_LOADING}`]: { width: "6rem", height: "4rem", boxSizing: "border-box" },
  [`.${IMAGE_LOADING} > img, .${IMAGE_LOADING} > video`]: { position: "absolute" },
  [`.${IMAGE_MISSING}`]: {
    display: "inline-flex",
    alignItems: "center",
    boxSizing: "border-box",
    height: "4rem",
    minWidth: "6rem",
    padding: "0 12px",
    fontSize: "13px",
    lineHeight: "normal",
    color: "var(--color-muted)",
  },
  [`.${IMAGE_MISSING} > span`]: { fontFamily: "var(--font-sans)", fontSize: "13px" },
};

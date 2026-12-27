import { Facet } from "@codemirror/state";
import { isExternalVideoUrl } from "../../buffer/image-item";

export type QuestionImage = { url: string; alt: string };
export type QuestionImageOpener = (urls: readonly string[], index: number) => void;
export const questionImageOpener = Facet.define<QuestionImageOpener, QuestionImageOpener | null>({
  combine: (values) => values[0] ?? null,
});

const failed = new Set<string>();

export function markQuestionImageFailed(url: string): void {
  failed.add(url);
}

export function markQuestionImageLoaded(url: string): void {
  failed.delete(url);
}

export function modalQuestionImages(images: readonly QuestionImage[]): readonly QuestionImage[] {
  return images.filter(({ url }) => !failed.has(url) && !isExternalVideoUrl(url));
}

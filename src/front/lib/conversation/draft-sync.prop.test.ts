import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { mergePromptImages } from "./draft-sync";

test.prop([fc.uniqueArray(fc.string(), { minLength: 5, maxLength: 20 })])(
  "別の端末と手元の両方で画像を編集したら、外したものは戻さず同じ追加を一度だけ残す",
  ([removedHere, removedThere, remote, local, shared, ...kept]) => {
    expect(
      mergePromptImages(
        [removedHere, removedThere, ...kept],
        [removedThere, ...kept, local, shared],
        [removedHere, ...kept, remote, shared],
      ),
    ).toEqual([...kept, remote, shared, local]);
  },
);

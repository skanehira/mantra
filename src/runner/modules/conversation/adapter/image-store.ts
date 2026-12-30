import type Database from "better-sqlite3";
import { err, ok } from "neverthrow";
import { extensionOfMediaType, readImageBlob, saveImage } from "../../../../shared/images/store";
import type { ImagePort, ImageReadError, ImageWritePort } from "../../../../shared/images/ports";

const missing: ImageReadError = {
  code: "invalid_input",
  message: "画像が見つかりません。貼り直してください",
};
const idPattern = /^[A-Za-z0-9_-]+$/;

export function createImageStore(
  sqlite: Database.Database,
  now: () => number = Date.now,
): ImagePort & ImageWritePort {
  return {
    read(conversationId, imageId) {
      if (!idPattern.test(conversationId) || !idPattern.test(imageId)) return err(missing);
      try {
        const image = readImageBlob(sqlite, conversationId, imageId);
        if (!image) return err(missing);
        const extension = extensionOfMediaType(image.mediaType);
        if (!extension) return err(missing);
        return ok({
          path: `images/${conversationId}/${imageId}.${extension}`,
          mediaType: image.mediaType,
          data: image.data,
        });
      } catch {
        return err({
          code: "internal",
          message: "画像を読み取れませんでした。もう一度操作してください。",
        });
      }
    },
    async write(conversationId, imageId, mediaType, data) {
      if (!extensionOfMediaType(mediaType))
        return err({ message: `画像の形式が対象外です: ${mediaType}` });
      try {
        return ok(await saveImage(sqlite, conversationId, imageId, mediaType, data, now()));
      } catch (error) {
        return err({ message: error instanceof Error ? error.message : String(error) });
      }
    },
  };
}

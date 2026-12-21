import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import sharp from "sharp";

export type ImageMediaType = "image/png" | "image/jpeg" | "image/gif" | "image/webp";
export type ImageExtension = "png" | "jpg" | "gif" | "webp";

const mediaTypes: Record<ImageExtension, ImageMediaType> = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};
const extensions: Record<ImageMediaType, ImageExtension> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

export function mediaTypeOfExtension(extension: string): ImageMediaType | undefined {
  return mediaTypes[extension as ImageExtension];
}

export function extensionOfMediaType(mediaType: string): ImageExtension | undefined {
  return extensions[mediaType as ImageMediaType];
}

export function isImageMediaType(value: string): value is ImageMediaType {
  return extensionOfMediaType(value) !== undefined;
}

export function hashImageBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function encodeImageForStorage(
  mediaType: string,
  bytes: Uint8Array,
): Promise<{ mediaType: string; data: Buffer }> {
  const data = Buffer.from(bytes);
  if (mediaType !== "image/png") return { mediaType, data };
  try {
    const converted = await sharp(data).webp({ lossless: true, effort: 4 }).toBuffer();
    return { mediaType: "image/webp", data: converted };
  } catch {
    return { mediaType, data };
  }
}

export function saveImageBlob(
  sqlite: Database.Database,
  conversationId: string,
  imageId: string,
  stored: { mediaType: string; data: Buffer },
  hash: string,
  createdAt: number,
): void {
  sqlite.transaction(() => {
    sqlite
      .prepare(
        "INSERT OR IGNORE INTO image_blobs (hash, media_type, bytes, data) VALUES (?, ?, ?, ?)",
      )
      .run(hash, stored.mediaType, stored.data.length, stored.data);
    sqlite
      .prepare(
        "INSERT INTO conversation_images (conversation_id, image_id, blob_hash, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(conversationId, imageId, hash, createdAt);
  })();
}

export async function saveImage(
  sqlite: Database.Database,
  conversationId: string,
  imageId: string,
  mediaType: string,
  bytes: Uint8Array,
  createdAt: number,
): Promise<{ mediaType: string; bytes: number }> {
  const stored = await encodeImageForStorage(mediaType, bytes);
  const hash = hashImageBytes(stored.data);
  saveImageBlob(sqlite, conversationId, imageId, stored, hash, createdAt);
  return { mediaType: stored.mediaType, bytes: stored.data.length };
}

export function readImageBlob(
  sqlite: Database.Database,
  conversationId: string,
  imageId: string,
): { mediaType: string; data: Buffer } | null {
  const row = sqlite
    .prepare(
      `SELECT b.media_type AS mediaType, b.data AS data
       FROM conversation_images ci
       JOIN image_blobs b ON b.hash = ci.blob_hash
       WHERE ci.conversation_id = ? AND ci.image_id = ?`,
    )
    .get(conversationId, imageId) as { mediaType: string; data: Buffer } | undefined;
  return row ?? null;
}

export function deleteConversationImages(sqlite: Database.Database, conversationId: string): void {
  sqlite.transaction(() => {
    sqlite.prepare("DELETE FROM conversation_images WHERE conversation_id = ?").run(conversationId);
    sqlite
      .prepare(
        `DELETE FROM image_blobs
         WHERE NOT EXISTS (
           SELECT 1 FROM conversation_images ci WHERE ci.blob_hash = image_blobs.hash
         )`,
      )
      .run();
  })();
}

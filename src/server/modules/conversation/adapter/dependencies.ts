import { randomUUID } from "node:crypto";
import { WORKSPACE_SWITCH_RECEIPT_TTL_MS } from "../../../../shared/ipc";
import { err, ok } from "neverthrow";
import type Database from "better-sqlite3";
import type { RunnerLink } from "../../../runner-link";
import { missingImage, type ConversationDependencies } from "../domain/ports";
import { readImageBlob, saveImage } from "../../../../shared/images/store";
import { createConversationRepository } from "./repository";
export function createConversationDependencies(options: {
  sqlite: Database.Database;
  runner: Pick<RunnerLink, "call">;
  id: () => string;
  now: () => number;
  changed: ConversationDependencies["changed"];
  reopened: ConversationDependencies["reopened"];
}): ConversationDependencies {
  const database = options.sqlite;
  return {
    repository: createConversationRepository(options.sqlite),
    runner: options.runner,
    id: options.id,
    workspaceSwitchAttempt: () => ({
      id: randomUUID(),
      expires_at: options.now() + WORKSPACE_SWITCH_RECEIPT_TTL_MS,
    }),
    now: options.now,
    changed: options.changed,
    reopened: options.reopened,
    images: {
      save: async (conversationId, imageId, mediaType, data) => {
        try {
          const saved = await saveImage(
            database,
            conversationId,
            imageId,
            mediaType,
            data,
            options.now(),
          );
          return ok(saved);
        } catch (error) {
          if (
            error instanceof Error &&
            "code" in error &&
            String((error as { code?: unknown }).code).startsWith("SQLITE_CONSTRAINT")
          )
            return err({
              code: "invalid_input",
              message: "画像を保存できません。貼り直してください。",
            });
          return err({
            code: "internal",
            message: "画像を保存できませんでした。もう一度貼り付けてください。",
          });
        }
      },
      read: (conversationId, imageId) => {
        try {
          const image = readImageBlob(database, conversationId, imageId);
          if (!image) return err(missingImage);
          return ok({ mediaType: image.mediaType, data: new Uint8Array(image.data) });
        } catch {
          return err({
            code: "internal",
            message: "画像を読み取れませんでした。もう一度操作してください。",
          });
        }
      },
    },
  };
}

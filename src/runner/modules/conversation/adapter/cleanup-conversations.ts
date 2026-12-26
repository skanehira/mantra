import type Database from "better-sqlite3";
import { closeWithdrawalKeyPrefix, retiredUsageTimerKey } from "../../../../shared/ipc";
import {
  selectDeletableConversationIds,
  type CleanupCandidate,
  type CleanupConversation,
  type CleanupLesson,
  type CleanupResult,
} from "../domain/consumed-conversations";

const idChunkSize = 400;

function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size)
    result.push(items.slice(index, index + size));
  return result;
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(",");
}

export function deletableConversationIds(sqlite: Database.Database): string[] {
  const conversations = sqlite
    .prepare(
      `SELECT c.id AS id, c.kind AS kind, c.parent_conversation_id AS parentId,
              c.closed_at AS closedAt, c.last_seq AS lastSeq,
              (SELECT s.through_seq FROM lesson_scans s WHERE s.conversation_id=c.id) AS scannedThroughSeq
       FROM conversations c WHERE c.kind IN ('chat', 'thread')`,
    )
    .all() as CleanupConversation[];
  const candidates = sqlite
    .prepare(
      "SELECT conversation_id AS conversationId, lesson_id AS lessonId, discard_reason AS discardReason FROM lesson_candidates",
    )
    .all() as CleanupCandidate[];
  const lessons = (
    sqlite
      .prepare(
        `SELECT l.id AS id, l.merged_into AS mergedInto, l.applied_at AS appliedAt, l.dismissed_at AS dismissedAt,
                EXISTS (
                  SELECT 1 FROM improvement_lessons il JOIN improvements i ON i.id=il.improvement_id
                  WHERE il.lesson_id=l.id AND i.state IN ('applied', 'rejected')
                ) AS terminalImprovement
         FROM lessons l`,
      )
      .all() as (Omit<CleanupLesson, "terminalImprovement"> & { terminalImprovement: number })[]
  ).map(({ terminalImprovement, ...lesson }) => ({
    ...lesson,
    terminalImprovement: terminalImprovement === 1,
  }));
  return selectDeletableConversationIds(conversations, candidates, lessons);
}

export function deleteConversations(
  sqlite: Database.Database,
  ids: readonly string[],
): CleanupResult {
  if (!ids.length) return { conversations: 0, images: 0 };
  return sqlite
    .transaction(() => {
      for (const part of chunks(ids, idChunkSize)) {
        const marks = placeholders(part.length);
        sqlite
          .prepare(
            `UPDATE stock_items SET thread_conversation_id=NULL WHERE thread_conversation_id IN (${marks})`,
          )
          .run(...part);
        sqlite
          .prepare(
            `DELETE FROM notifications WHERE target_kind='conversation' AND target_id IN (${marks})`,
          )
          .run(...part);
        sqlite
          .prepare(
            `UPDATE cli_session_imports SET conversation_id=NULL, state='detached' WHERE conversation_id IN (${marks})`,
          )
          .run(...part);
        const settingKeys = part.flatMap((id) => [
          closeWithdrawalKeyPrefix + id,
          retiredUsageTimerKey(id),
        ]);
        sqlite
          .prepare(`DELETE FROM settings WHERE key IN (${placeholders(settingKeys.length)})`)
          .run(...settingKeys);
      }
      for (const part of chunks(ids, idChunkSize))
        sqlite
          .prepare(`DELETE FROM conversations WHERE id IN (${placeholders(part.length)})`)
          .run(...part);
      const images = sqlite
        .prepare(
          `DELETE FROM image_blobs WHERE NOT EXISTS (
             SELECT 1 FROM conversation_images ci WHERE ci.blob_hash=image_blobs.hash
           )`,
        )
        .run().changes;
      return { conversations: ids.length, images };
    })
    .immediate();
}

export function reclaimSpace(sqlite: Database.Database): void {
  const mode = sqlite.pragma("auto_vacuum", { simple: true }) as number;
  if (mode !== 2) {
    sqlite.pragma("auto_vacuum = INCREMENTAL");
    sqlite.exec("VACUUM");
  } else sqlite.exec("PRAGMA incremental_vacuum");
  try {
    sqlite.pragma("wal_checkpoint(TRUNCATE)");
  } catch {
    // ほかの接続が読んでいるあいだは WAL を切り詰めない。
  }
}

export function runConversationCleanup(sqlite: Database.Database): CleanupResult {
  const ids = deletableConversationIds(sqlite);
  const result = deleteConversations(sqlite, ids);
  const freePages = sqlite.pragma("freelist_count", { simple: true }) as number;
  if (result.conversations > 0 || freePages > 0) reclaimSpace(sqlite);
  return result;
}

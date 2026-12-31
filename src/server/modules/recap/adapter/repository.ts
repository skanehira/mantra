import { eq, sql } from "drizzle-orm";
import { Result } from "neverthrow";
import type { OpenedDatabase } from "../../../../shared/db/open";
import { conversations } from "../../../../shared/db/schema";
import type { RecapError, RecapRepository } from "../domain/ports";

type Database = Pick<OpenedDatabase["db"], "select" | "update" | "transaction">;
const internal = (): RecapError => ({
  code: "internal",
  message: "会話の状況を読み書きできませんでした。もう一度操作してください。",
});
export function createRecapRepository(database: () => Database): RecapRepository {
  return {
    saveRead: (id, { readSeq, position }) =>
      Result.fromThrowable(
        () =>
          database().transaction((db) => {
            const target = eq(conversations.id, id);
            const before = db
              .select({
                kind: conversations.kind,
                parentId: conversations.parentConversationId,
                lastReadSeq: conversations.lastReadSeq,
              })
              .from(conversations)
              .where(target)
              .get();
            if (!before) return undefined;
            if (readSeq === undefined && position === undefined)
              return { advanced: false, advancedThreadOf: null };
            const after = db
              .update(conversations)
              .set({
                lastReadSeq:
                  readSeq === undefined
                    ? undefined
                    : sql`max(${conversations.lastReadSeq}, min(${readSeq}, ${conversations.lastSeq}))`,
                lastPosition: position,
              })
              .where(target)
              .returning({ lastReadSeq: conversations.lastReadSeq })
              .get();
            const advanced = after !== undefined && after.lastReadSeq > before.lastReadSeq;
            return {
              advanced,
              advancedThreadOf: advanced && before.kind === "thread" ? before.parentId : null,
            };
          }),
        internal,
      )(),
  };
}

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
  const repository: RecapRepository = {
    saveRead: (id, input) =>
      Result.fromThrowable(
        () =>
          database().transaction((db) => {
            const read = () =>
              db
                .select({
                  kind: conversations.kind,
                  parentId: conversations.parentConversationId,
                  lastReadSeq: conversations.lastReadSeq,
                })
                .from(conversations)
                .where(eq(conversations.id, id))
                .get();
            const before = read();
            if (!before) return undefined;
            if (input.readSeq !== undefined || input.position !== undefined)
              db.update(conversations)
                .set({
                  ...(input.readSeq === undefined
                    ? {}
                    : {
                        lastReadSeq: sql`max(${conversations.lastReadSeq}, min(${input.readSeq}, ${conversations.lastSeq}))`,
                      }),
                  ...(input.position === undefined ? {} : { lastPosition: input.position }),
                })
                .where(eq(conversations.id, id))
                .run();
            const advanced = (read()?.lastReadSeq ?? before.lastReadSeq) > before.lastReadSeq;
            return {
              advanced,
              advancedThreadOf: advanced && before.kind === "thread" ? before.parentId : null,
            };
          }),
        internal,
      )(),
  };
  return repository;
}

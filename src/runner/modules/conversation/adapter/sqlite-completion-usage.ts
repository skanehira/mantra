import { lt, sql } from "drizzle-orm";
import type { OpenedDatabase } from "../../../../shared/db/open";
import { completionUsage } from "../../../../shared/db/schema";
import type { CompletionUsage } from "../usecase/record-completion-usage";

export function saveCompletionUsage(
  db: OpenedDatabase["db"],
  row: CompletionUsage,
  cutoff: number,
) {
  db.transaction((tx) => {
    tx.insert(completionUsage)
      .values({
        ...row,
        conversationId: sql`(SELECT id FROM conversations WHERE id = ${row.conversationId})`,
      })
      .run();
    tx.delete(completionUsage).where(lt(completionUsage.createdAt, cutoff)).run();
  });
}

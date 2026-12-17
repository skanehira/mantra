import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { Result } from "neverthrow";
import type { OpenedDatabase } from "../../../../shared/db/open";
import { conversations, drafts, stockItems } from "../../../../shared/db/schema";
import { releaseReservationKey } from "../../../../shared/ipc";
import { quoteSchema } from "../../../../shared/stock";
import type { StockRecord, StockRepositoryPort } from "../domain/ports";

export function createStockRepository(database: () => OpenedDatabase["db"]): StockRepositoryPort {
  const query = (db = database()) =>
    db
      .select({ stock: stockItems, thread: conversations })
      .from(stockItems)
      .leftJoin(conversations, eq(stockItems.threadConversationId, conversations.id));
  type Row = ReturnType<ReturnType<typeof query>["all"]>[number];
  const record = ({ stock, thread }: Row): StockRecord => ({
    id: stock.id,
    conversationId: stock.conversationId,
    kind: stock.kind,
    text: stock.text,
    images: stock.images,
    quote: quoteSchema.parse(JSON.parse(stock.quote ?? "null")),
    state: stock.state,
    sentAt: stock.sentAt,
    sentSeq: stock.sentSeq,
    githubCommentUrl: stock.githubCommentUrl,
    thread:
      thread === null
        ? null
        : {
            id: thread.id,
            title: thread.title,
            runState: thread.runState,
            closed: thread.closedAt !== null,
          },
  });
  const read = (id: string, db = database()) => {
    const row = query(db).where(eq(stockItems.id, id)).get();
    return row === undefined ? undefined : record(row);
  };
  const guard = <T>(operation: () => T) =>
    Result.fromThrowable(operation, () => ({
      code: "internal" as const,
      message: "質問・指示を読み書きできませんでした。もう一度操作してください",
    }))();
  const close = (db: OpenedDatabase["db"], id: string, at: number, token: string) =>
    db
      .update(conversations)
      .set({ closedAt: at })
      .where(
        and(
          eq(conversations.id, id),
          eq(conversations.kind, "thread"),
          isNull(conversations.closedAt),
          sql`EXISTS (SELECT 1 FROM settings WHERE key=${releaseReservationKey(id)} AND json_extract(value, '$.token')=${token} AND json_extract(value, '$.expiresAt') > unixepoch('subsec') * 1000)`,
        ),
      )
      .run().changes === 1;
  return {
    conversation: (id) =>
      guard(() =>
        database()
          .select({
            id: conversations.id,
            kind: conversations.kind,
            parentConversationId: conversations.parentConversationId,
            closedAt: conversations.closedAt,
          })
          .from(conversations)
          .where(eq(conversations.id, id))
          .get(),
      ),
    list: (id) =>
      guard(() =>
        query()
          .where(and(eq(stockItems.conversationId, id), ne(stockItems.state, "cancelled")))
          .orderBy(asc(stockItems.id))
          .all()
          .map(record),
      ),
    get: (id) => guard(() => read(id)),
    add: (id, conversationId, input) =>
      guard(() => {
        database()
          .insert(stockItems)
          .values({
            id,
            conversationId,
            kind: input.kind,
            text: input.text,
            images: input.images,
            quote: JSON.stringify(input.quote),
            state: "stocked",
          })
          .run();
        return read(id)!;
      }),
    update: (id, from, to, change, fromImages) =>
      guard(() => {
        const updated = database()
          .update(stockItems)
          .set({
            state: to,
            ...(change?.text === undefined ? {} : { text: change.text }),
            ...(change?.images === undefined ? {} : { images: change.images }),
          })
          .where(
            and(
              eq(stockItems.id, id),
              eq(stockItems.state, from),
              ...(change?.images === undefined || fromImages === undefined
                ? []
                : [sql`${stockItems.images} = ${JSON.stringify(fromImages)}`]),
            ),
          )
          .returning({ id: stockItems.id })
          .get();
        return updated === undefined ? undefined : read(id);
      }),
    threads: (id) =>
      guard(() =>
        database()
          .select({
            conversation: conversations,
            stock: stockItems,
            latestAnswerText: sql<string | null>`(
              SELECT e.payload ->> 'text' FROM conversation_events e
              WHERE e.conversation_id = ${conversations.id} AND e.type = 'assistant_text'
                AND e.payload ->> 'parent_tool_use_id' IS NULL
              ORDER BY e.seq DESC LIMIT 1
            )`,
            unread: sql<number>`EXISTS (
              SELECT 1 FROM conversation_events e
              WHERE e.conversation_id = ${conversations.id} AND e.seq > ${conversations.lastReadSeq}
                AND e.type NOT IN ('user_message', 'retracted', 'background_tasks', 'subagent_started', 'subagent_ended')
                AND NOT (
                  e.type IN ('assistant_text', 'tool_use', 'tool_result', 'diff')
                  AND e.payload ->> 'parent_tool_use_id' IS NOT NULL
                )
            )`,
          })
          .from(conversations)
          .innerJoin(
            stockItems,
            and(
              eq(stockItems.threadConversationId, conversations.id),
              eq(stockItems.kind, "question"),
            ),
          )
          .where(and(eq(conversations.parentConversationId, id), eq(conversations.kind, "thread")))
          .orderBy(asc(conversations.id))
          .all()
          .map(({ conversation, stock, latestAnswerText, unread }) => ({
            id: conversation.id,
            title: conversation.title,
            stockId: stock.id,
            quote: quoteSchema.parse(JSON.parse(stock.quote ?? "null")),
            runState: conversation.runState,
            closedAt: conversation.closedAt,
            lastActivityAt: conversation.lastActivityAt,
            latestAnswerText,
            unread: unread === 1,
          })),
      ),
    finishTransaction: (operation) =>
      guard(() =>
        database().transaction(
          (tx) =>
            operation({
              sourceQuestion: (id) => {
                const source = tx
                  .select({ conversationId: stockItems.conversationId, quote: stockItems.quote })
                  .from(stockItems)
                  .innerJoin(
                    conversations,
                    and(
                      eq(conversations.id, id),
                      eq(conversations.parentConversationId, stockItems.conversationId),
                    ),
                  )
                  .where(
                    and(
                      eq(stockItems.threadConversationId, id),
                      eq(stockItems.kind, "question"),
                      eq(stockItems.state, "sent"),
                    ),
                  )
                  .get();
                return (
                  source && {
                    ...source,
                    quote: quoteSchema.parse(JSON.parse(source.quote ?? "null")),
                  }
                );
              },
              close: (id, at, token) => close(tx, id, at, token),
              addInstruction: (id, conversationId, threadId, text, quote) => {
                tx.insert(stockItems)
                  .values({
                    id,
                    conversationId,
                    quote: JSON.stringify(quote),
                    text,
                    kind: "instruction",
                    state: "stocked",
                    threadConversationId: threadId,
                  })
                  .run();
                return read(id, tx)!;
              },
              deleteDraft: (id) => {
                tx.delete(drafts).where(eq(drafts.conversationId, id)).run();
              },
            }),
          { behavior: "immediate" },
        ),
      ),
    close: (id, at, token) => guard(() => close(database(), id, at, token)),
  };
}

import { Hono } from "hono";
import { lessonQuerySchema } from "../../../../shared/api/lessons";
import type { createLessonReader } from "../../../../shared/lessons/lesson-read-repository";

export function createLessonRoutes(read: ReturnType<typeof createLessonReader>) {
  return new Hono()
    .onError((_error, c) =>
      c.json(
        {
          error: {
            code: "internal",
            message: "教訓を読み込めませんでした。もう一度お試しください。",
          },
        },
        500,
      ),
    )
    .get("/lessons", (c) => {
      const query = lessonQuerySchema.safeParse(c.req.query());
      if (!query.success)
        return c.json(
          {
            error: { code: "invalid_input", message: "教訓の状態または反映先を確認してください。" },
          },
          400,
        );
      const lessons = read(query.data);
      if (lessons === null)
        return c.json(
          {
            error: {
              code: "not_found",
              message: "プロジェクトが見つかりません。指定を確認してください。",
            },
          },
          404,
        );
      return c.json({ lessons });
    });
}

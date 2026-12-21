import { expect, it, vi } from "vite-plus/test";
import { createProjectSettingsApi } from "./project-settings-api";

it("スキルの候補は projectId をクエリに付け、無いときは付けずに GET /api/skill-candidates を読む", async () => {
  const body = { skills: [{ name: "dev-impl", sources: ["harness"] }], truncated: false };
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(body));
  const api = createProjectSettingsApi(fetcher);
  expect(await api.skillCandidates("p1")).toEqual(body);
  expect(await api.skillCandidates()).toEqual(body);
  expect(fetcher.mock.calls).toEqual([
    ["/api/skill-candidates?projectId=p1", undefined],
    ["/api/skill-candidates", undefined],
  ]);
});

it("スキルの候補を読めないときは、サーバーの message を出す", async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json(
      {
        error: {
          code: "not_found",
          message: "プロジェクトが見つかりません。一覧から選び直してください。",
        },
      },
      { status: 404 },
    ),
  );
  await expect(createProjectSettingsApi(fetcher).skillCandidates("p1")).rejects.toThrow(
    "プロジェクトが見つかりません。一覧から選び直してください。",
  );
});

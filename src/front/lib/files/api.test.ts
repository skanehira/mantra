import { expect, test, vi } from "vite-plus/test";
import { createFilesApi } from "./api";

test("プロジェクトの範囲の API は、/api/projects/:id の下を読む", async () => {
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ files: ["README.md"], truncated: false, changed: [] }),
  );

  const listed = await createFilesApi(fetcher, "projects").list("p1");

  expect({ listed, urls: fetcher.mock.calls.map(([url]) => url) }).toEqual({
    listed: { files: ["README.md"], truncated: false, changed: [] },
    urls: ["/api/projects/p1/files"],
  });
});

test.each([
  {
    name: "通信に失敗した",
    fetcher: async (): Promise<Response> => {
      throw new TypeError("Failed to fetch");
    },
  },
  {
    name: "応答から文を読めない",
    fetcher: async () => new Response("<html>Bad Gateway</html>", { status: 502 }),
  },
])("ファイルを開く要求が「$name」ときは、もう一度押すよう案内する", async ({ fetcher }) => {
  const message = await createFilesApi(fetcher)
    .open("c1", "docs")
    .catch((error: Error) => error.message);

  expect(message).toBe("サーバーに届きませんでした。もう一度押してください");
});

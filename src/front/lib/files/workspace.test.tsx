import { render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { expect, test, vi } from "vite-plus/test";
import { BufferController } from "../../buffer/controller";
import { projectFileTreeView } from "../../buffer/right-window";
import { createFilesApi } from "./api";
import { createFilesWorkspace } from "./workspace";

function mountTree(
  url: string,
  view: { view: string; target: string },
  files: (id: string) => string[],
) {
  const controller = new BufferController({ url });
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const address =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const id = address.split("/").at(-2)!;
    if (address.endsWith("/changes")) return Response.json({ files: [] });
    if (address.endsWith("/files")) {
      return Response.json({ files: files(id), changed: [], truncated: false });
    }
    return Response.json({});
  });
  const api = createFilesApi(fetcher);
  const workspace = createFilesWorkspace({
    api,
    projectApi: createFilesApi(fetcher, "projects"),
    controller,
    schedule: () => () => {},
    watch: () => () => {},
    prepare: async (scope) => scope,
    readStart: (scope) => scope,
    refreshScope: async (id) => ({ id, cwd: "", lastSeq: 0 }),
    entryId: () => "entry",
    scope: (id) => ({ id, cwd: "", lastSeq: 0 }),
  });
  const rendered = render(
    <SWRConfig value={{ provider: () => new Map() }}>{workspace.tree(view)}</SWRConfig>,
  );
  return { rendered, fetcher };
}

test("右のウィンドウのファイルツリーは、操作中の画面に頼らず表示の対象の会話から読む", async () => {
  const { rendered, fetcher } = mountTree(
    "/conversations/c1",
    { view: "file-tree", target: "c2" },
    (id) => (id === "c2" ? ["c2-only.ts"] : ["c1-only.ts"]),
  );
  try {
    await waitFor(() => expect(screen.getByText("c2-only.ts")).toBeVisible());
    expect(
      fetcher.mock.calls
        .map(([input]) =>
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        )
        .filter((url) => url.endsWith("/files")),
    ).toEqual(["/api/conversations/c2/files"]);
  } finally {
    rendered.unmount();
  }
});

test("右のウィンドウのファイルツリーは、操作中の画面に頼らず表示の対象のプロジェクトから読む", async () => {
  const { rendered, fetcher } = mountTree(
    "/conversations/c1",
    { view: projectFileTreeView, target: "p2" },
    (id) => (id === "p2" ? ["p2-only.ts"] : ["c1-only.ts"]),
  );
  try {
    await waitFor(() => expect(screen.getByText("p2-only.ts")).toBeVisible());
    expect(
      fetcher.mock.calls
        .map(([input]) =>
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        )
        .filter((url) => url.endsWith("/files")),
    ).toEqual(["/api/projects/p2/files"]);
  } finally {
    rendered.unmount();
  }
});

test("ファイルツリーと中身の検索は会話かプロジェクトを開いているときだけ使える印を持つ", () => {
  const controller = new BufferController({ url: "/projects/p1" });
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({}));
  const workspace = createFilesWorkspace({
    api: createFilesApi(fetcher),
    projectApi: createFilesApi(fetcher, "projects"),
    controller,
    schedule: () => () => {},
    watch: () => () => {},
    prepare: async (scope) => scope,
    readStart: (scope) => scope,
    refreshScope: async (id) => ({ id, cwd: "", lastSeq: 0 }),
    entryId: () => "entry",
    scope: (id) => ({ id, cwd: "", lastSeq: 0 }),
  });
  const stop = workspace.start();
  try {
    expect(controller.actions.describe("files.tree")?.requiresConversationOrProject).toBe(true);
    expect(controller.actions.describe("files.grep")?.requiresConversationOrProject).toBe(true);
  } finally {
    stop();
  }
});

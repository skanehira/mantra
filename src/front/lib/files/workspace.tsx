import type { ReactNode } from "react";
import type { ScreenContent } from "../../App";
import type { BufferController } from "../../buffer/controller";
import type { ActionDef } from "../../buffer/keymap/registry";
import type { TimerPort } from "../../buffer/position-store";
import { projectFileTreeView, type RightView } from "../../buffer/right-window";
import { ChangesView } from "../../components/files/ChangesView";
import { FileTree } from "../../components/files/FileTree";
import { FileView } from "../../components/files/FileView";
import { ConversationSplit } from "../../components/files/SideFile";
import { SearchResults } from "../../components/files/SearchResults";
import type { FileContentResponse } from "../../../shared/files";
import { ConversationApiError } from "../conversation/api";
import { parseRoute, routeUrl, screenKey, type Route } from "../routes";
import type { StockSession } from "../stock/session";
import type { FilesApi } from "./api";
import type { FileControls, FileScope, FileViewContext, TreeControls } from "./context";
import { fileViewName, fileViewNames, sideFileViewNames } from "./display";
import { openTarget } from "./open-target";
import { conversationFilePath, pathAtCursor } from "./path-at-cursor";
import { fileDiff } from "./realtime";
import { createSideFileStore, type SideFileStore } from "./side-file-store";
import { fileRange, projectFileViews, type FileRange } from "./scope";

const outside = "会話のディレクトリの外のファイルは開けません";
const narrow = "幅が足りないため、画面いっぱいに開きました";
const deniedStock = "差分には、会話かファイルの表示で質問と指示を付けてください";
type Range = FileRange["kind"];
type PreparedFile = { url: string; entry: string; data: FileContentResponse; scope: FileScope };
export const filesRouteViews = new Set(["file", "changes", "grep", "files"]);

function positive(text: string | null): number {
  const number = Number(text);
  return Number.isSafeInteger(number) && number > 0 ? number : 1;
}

function rangeUrl(range: Range, id: string): string {
  return `/${range === "project" ? "projects" : "conversations"}/${encodeURIComponent(id)}`;
}

function conversationUrl(id: string): string {
  return rangeUrl("conversation", id);
}

function fileUrl(range: Range, id: string, path: string, line: number, end?: number): string {
  return `${rangeUrl(range, id)}/file?${new URLSearchParams({
    path,
    line: String(line),
    ...(end === undefined ? {} : { end: String(end) }),
  })}`;
}

function treeKey(range: Range, id: string): string {
  return `${range}:${id}`;
}

function projectScope(id: string): FileScope {
  return { id, cwd: "", lastSeq: 0 };
}

export function createFilesWorkspace({
  api,
  projectApi,
  controller,
  schedule,
  watch,
  prepare,
  readStart,
  refreshScope,
  entryId,
  scope,
  stock,
  mainWidth = () => 0,
}: {
  api: FilesApi;
  projectApi?: FilesApi;
  controller: BufferController;
  schedule: TimerPort["schedule"];
  watch: FileViewContext["watch"];
  prepare: (scope: FileScope, signal?: AbortSignal) => Promise<FileScope>;
  readStart: FileViewContext["readStart"];
  refreshScope: (id: string) => Promise<FileScope>;
  entryId: () => string;
  scope: (id: string) => FileScope | undefined;
  stock?: (id: string) => StockSession;
  mainWidth?: (splitId?: string) => number;
}) {
  const files = new Map<string, FileControls>();
  const trees = new Map<string, TreeControls>();
  const folds = new Map<string, ReadonlySet<string>>();
  let prepared: PreparedFile | undefined;
  let pendingFile: AbortController | undefined;
  let pendingSearch: AbortController | undefined;
  const currentRoute = () => parseRoute(controller.options.url ?? "/");
  const currentScope = () => {
    const route = currentRoute();
    return route.kind === "conversation" && route.id ? scope(route.id) : undefined;
  };
  const currentTarget = (): FileRange | undefined => {
    const url = controller.options.url ?? "/";
    const range = fileRange(url);
    if (range?.kind === "project") return projectApi ? range : undefined;
    if (range?.kind === "conversation") {
      const root = scope(range.id);
      return root ? { kind: "conversation", id: root.id } : undefined;
    }
    const route = parseRoute(url);
    if (route.kind === "terminal" && route.id) {
      const destination = controller.options.terminalDestination?.(route.id) ?? null;
      const root = destination ? scope(destination) : undefined;
      return root ? { kind: "conversation", id: root.id } : undefined;
    }
    return undefined;
  };
  const currentPath = () => {
    const route = currentRoute();
    return route.view === "file" && fileRange(routeUrl(route))
      ? (new URLSearchParams(route.query).get("path") ?? undefined)
      : undefined;
  };
  const onConversationScreen = () => {
    const route = currentRoute();
    return route.kind === "conversation" && !!route.id && !route.view;
  };
  const navigateMain = (url: string, remember = true, entry?: string) => {
    const place = controller.context();
    if (remember) controller.pushJump(place.window, place.line);
    return controller.navigate(url, entry);
  };
  const open = async (
    range: Range,
    id: string,
    path: string,
    line: number,
    column = 0,
    entry?: string,
    remember = true,
    end?: number,
  ) => {
    const url = fileUrl(range, id, path, line, end);
    const view = fileViewName(range, path);
    const current = routeUrl(currentRoute()) === url ? files.get(url) : undefined;
    if (current) {
      controller.focus("main");
      controller.place("main", line - 1, column);
      current.reload();
      if (end !== undefined) current.flash(line - 1, end - 1);
      return;
    }
    controller.positions.setPosition(`${url}:main:${view}`, {
      line: line - 1,
      column,
      topLine: line - 1,
    });
    await navigateMain(url, remember, entry);
  };
  const openFromConversation = async (
    context: FileScope,
    path: string,
    line: number,
  ): Promise<boolean> => {
    const { url: previousUrl, entry: previousEntry } = controller.options;
    pendingFile?.abort();
    const request = new AbortController();
    pendingFile = request;
    const active = () =>
      !request.signal.aborted &&
      previousUrl === controller.options.url &&
      previousEntry === controller.options.entry;
    const stop = controller.subscribe(() => {
      if (!active()) request.abort();
    });
    try {
      const root = await refreshScope(context.id);
      if (!active()) return false;
      const metadata = await prepare(root, request.signal);
      if (!active()) return false;
      const scope = readStart(metadata);
      const data = await api.content(scope.id, path, request.signal);
      if (!active()) return false;
      const entry = entryId();
      prepared = { url: fileUrl("conversation", scope.id, data.path, line), entry, data, scope };
      stop();
      await open("conversation", scope.id, data.path, line, 0, entry);
      return true;
    } catch (error) {
      if (!active()) return false;
      controller.notify(
        error instanceof Error ? error.message : "ファイルを開けませんでした",
        "error",
      );
      if (error instanceof ConversationApiError && error.status === 404)
        trees.get(treeKey("conversation", context.id))?.reload();
      return false;
    } finally {
      stop();
      if (pendingFile === request) pendingFile = undefined;
    }
  };
  const sideStores = new Map<string, SideFileStore>();
  const sideFor = (conversation: string): SideFileStore => {
    let store = sideStores.get(conversation);
    if (!store) {
      store = createSideFileStore({
        api,
        controller,
        schedule,
        mainWidth,
        openScreen: (id, path, line, column) =>
          open("conversation", id, path, line, column, undefined, false),
        reloadStock: (id) => void stock?.(id).load("stock"),
        reloadTree: (id) => trees.get(treeKey("conversation", id))?.reload(),
        watchFile: (id, changed) => {
          const root = scope(id);
          if (!root) return () => {};
          return watch(readStart(root), (message) => {
            const diff = fileDiff(message);
            const path = diff && conversationFilePath(diff.path, root.cwd);
            if (path) changed(path);
          });
        },
      });
      sideStores.set(conversation, store);
    }
    return store;
  };
  const currentConversationId = () => {
    const route = currentRoute();
    return route.kind === "conversation" && route.id ? route.id : undefined;
  };
  controller.options.sideFileRestorable = (conversationId, splitId) =>
    controller.positions.sideFile(conversationId) !== null &&
    openTarget({ from: "restore", sideOpen: false, mainWidth: mainWidth(splitId) }) === "side";
  const openBeside = async (path: string, line: number, screen: () => Promise<boolean>) => {
    const conversation = currentConversationId();
    if (!conversation) return;
    const side = sideFor(conversation);
    const target = openTarget({
      from: onConversationScreen() ? "conversation" : "other",
      sideOpen: side.isOpen(),
      mainWidth: mainWidth(),
    });
    if (target === "side") {
      const place = controller.context();
      controller.pushJump(place.window, place.line);
      side.open({ path, line });
      return;
    }
    if ((await screen()) && target === "narrow") controller.notify(narrow, "info");
  };

  const contextFor = (range: Range, rangeApi: FilesApi): FileViewContext => ({
    range,
    api: rangeApi,
    controller,
    schedule,
    watch: range === "conversation" ? watch : () => () => {},
    readStart: range === "conversation" ? readStart : (start) => start,
    async search(id, mode, query) {
      if (!query.trim()) throw new Error("検索する語を入れてください");
      pendingSearch?.abort();
      const request = new AbortController();
      pendingSearch = request;
      try {
        return await rangeApi.search(id, mode, query, request.signal);
      } finally {
        if (pendingSearch === request) pendingSearch = undefined;
      }
    },
    openFile: (id, path, line, column) => {
      const root = range === "conversation" ? currentScope() : undefined;
      if (!root || root.id !== id || !onConversationScreen())
        return open(range, id, path, line, column);
      return openBeside(path, line, async () => {
        await open(range, id, path, line, column);
        return true;
      });
    },
    openChanges: (id) => {
      void navigateMain(`${conversationUrl(id)}/changes`);
    },
    openRecord: (id, seq) => {
      void navigateMain(`${conversationUrl(id)}?seq=${seq}`, true, entryId());
    },
    reloadTree: (id) => trees.get(treeKey(range, id))?.reload(),
    controlFile(url, controls) {
      files.set(url, controls);
      return () => {
        if (files.get(url) === controls) files.delete(url);
      };
    },
    controlTree(id, controls) {
      const key = treeKey(range, id);
      trees.set(key, controls);
      return () => {
        if (trees.get(key) === controls) trees.delete(key);
      };
    },
    treeFolders: (id) => folds.get(treeKey(range, id)) ?? new Set<string>(),
    rememberFolders: (id, expanded) => {
      folds.set(treeKey(range, id), expanded);
    },
  });
  const context = contextFor("conversation", api);
  const projectContext = projectApi && contextFor("project", projectApi);

  const treeView = (range: Range) => (range === "project" ? projectFileTreeView : "file-tree");
  const currentTree = () => {
    const target = currentTarget();
    const view = controller.right.current;
    return target && view?.view === treeView(target.kind) && view.target === target.id
      ? trees.get(treeKey(target.kind, target.id))
      : undefined;
  };
  const openOnServer = async () => {
    const target = currentTarget();
    const path = currentTree()?.selected();
    const rangeApi = target?.kind === "project" ? projectApi : api;
    if (!target || !path || !rangeApi) return;
    try {
      const opened = await rangeApi.open(target.id, path);
      controller.notify(`サーバーの Mac で開きました: ${opened.path}`);
    } catch (error) {
      controller.notify(error instanceof Error ? error.message : String(error), "error");
      if (error instanceof ConversationApiError && error.status === 404)
        trees.get(treeKey(target.kind, target.id))?.reload();
    }
  };
  const currentFile = () => {
    const route = currentRoute();
    return files.get(routeUrl(route));
  };
  const requireSearchScope = () => {
    const target = currentTarget();
    if (!target) controller.notify("会話かプロジェクトを開いてから検索してください", "error");
    return target;
  };
  const search = (view: "grep" | "files", query: string) => {
    const target = requireSearchScope();
    if (!target) return;
    if (!query.trim()) {
      controller.notify("検索する語を入れてください", "error");
      return;
    }
    const url = `${rangeUrl(target.kind, target.id)}/${view}?${new URLSearchParams({ q: query })}`;
    pendingSearch?.abort();
    return navigateMain(url, false, entryId());
  };

  const screen = (
    files: FileViewContext,
    route: Route,
    root: FileScope,
    file?: { scope: FileScope; data?: FileContentResponse; stock?: StockSession },
    onResolved?: (available: boolean) => void,
  ): ScreenContent => {
    const params = new URLSearchParams(route.query);
    if (route.view === "file") {
      const path = params.get("path") ?? "";
      return {
        kind: "ready",
        title: path,
        fullWindow: true,
        content: (
          <FileView
            files={files}
            scope={file?.scope ?? root}
            url={routeUrl(route)}
            path={path}
            startLine={params.has("line") ? positive(params.get("line")) - 1 : undefined}
            flashEnd={params.has("end") ? positive(params.get("end")) - 1 : undefined}
            initialContent={file?.data}
            onResolved={onResolved}
            stock={file?.stock}
          />
        ),
      };
    }
    if (route.view === "changes")
      return {
        kind: "ready",
        title: "AI が変えた箇所",
        fullWindow: true,
        content: <ChangesView files={files} id={root.id} />,
      };
    const mode = route.view === "grep" ? "content" : "name";
    const title = mode === "content" ? "ファイルの中身を検索" : "ファイルの名前を検索";
    return {
      kind: "ready",
      title,
      fullWindow: true,
      content: (
        <SearchResults
          files={files}
          id={root.id}
          mode={mode}
          query={params.get("q") ?? ""}
          entry={screenKey(route)}
        />
      ),
    };
  };

  return {
    sidePath: () => {
      const id = currentConversationId();
      return id ? sideFor(id).path() : undefined;
    },
    enterConversation(id: string, splitId?: string) {
      const root = scope(id);
      if (root) sideFor(id).enter(id, root.id, splitId);
    },
    leaveConversation: (id: string) => sideStores.get(id)?.leave(id),
    split(id: string, children: ReactNode) {
      const root = scope(id);
      return (
        <ConversationSplit
          store={sideFor(id)}
          scope={root}
          conversation={id}
          stock={root && stock?.(root.id)}
          controller={controller}
        >
          {children}
        </ConversationSplit>
      );
    },
    openFile: (
      id: string,
      path: string,
      line: number,
      column?: number,
      entry?: string,
      end?: number,
    ) => open("conversation", id, path, line, column, entry, true, end),
    takePrepared(route: Route): PreparedFile | undefined {
      if (!prepared || prepared.entry !== route.entry || prepared.url !== routeUrl(route))
        return undefined;
      const opening = prepared;
      prepared = undefined;
      return opening;
    },
    async render(
      route: Route,
      root: FileScope,
      prepared?: PreparedFile,
      onResolved?: (available: boolean) => void,
    ): Promise<ScreenContent> {
      if (route.view !== "file") return screen(context, route, root);
      const opening = prepared?.scope ?? (await prepare(root));
      return screen(
        context,
        route,
        root,
        { scope: opening, data: prepared?.data, stock: stock?.(opening.id) },
        onResolved,
      );
    },
    renderProject(route: Route): ScreenContent | undefined {
      if (
        !projectContext ||
        route.kind !== "project" ||
        !route.id ||
        !route.view ||
        !projectFileViews.has(route.view)
      )
        return undefined;
      return screen(projectContext, route, projectScope(route.id));
    },
    tree(view: RightView) {
      if (view.view === projectFileTreeView) {
        if (!projectContext || !view.target) return null;
        const target = currentTarget();
        return (
          <FileTree
            key={treeKey("project", view.target)}
            files={projectContext}
            scope={projectScope(view.target)}
            currentPath={
              target?.kind === "project" && target.id === view.target ? currentPath() : undefined
            }
          />
        );
      }
      if (view.view !== "file-tree") return null;
      const root = scope(view.target);
      if (!root) return null;
      const target = currentTarget();
      return (
        <FileTree
          key={treeKey("conversation", root.id)}
          files={context}
          scope={root}
          currentPath={
            target?.kind === "conversation" && target.id === root.id ? currentPath() : undefined
          }
        />
      );
    },
    start() {
      const action = (
        name: string,
        label: string,
        run: ActionDef["run"],
        views?: string[],
        requiresConversationOrProject?: boolean,
      ) =>
        controller.actions.register({
          name,
          label,
          group: "そのほか",
          where: "ファイル",
          views,
          run,
          ...(requiresConversationOrProject ? { requiresConversationOrProject } : {}),
        });
      const oldTarget = controller.options.openTarget;
      const intercept: typeof oldTarget = (target, actionContext) => {
        const targetRoute = parseRoute(target.url);
        const root = currentScope();
        if (
          root &&
          actionContext.view === "conversation" &&
          targetRoute.kind === "conversation" &&
          targetRoute.view === "file"
        ) {
          const params = new URLSearchParams(targetRoute.query);
          const path = conversationFilePath(params.get("path") ?? "", root.cwd);
          const line = positive(params.get("line"));
          if (path) void openBeside(path, line, () => openFromConversation(root, path, line));
          else controller.notify(outside, "error");
          return true;
        }
        return oldTarget?.(target, actionContext) ?? false;
      };
      controller.options.openTarget = intercept;
      const removers = [
        action(
          "files.tree",
          "ファイルツリー",
          () => {
            const target = currentTarget();
            if (!target) {
              controller.notify("会話かプロジェクトを開いてから使えます", "error");
              return;
            }
            currentTree()?.reveal(currentPath());
            controller.openRight({ view: treeView(target.kind), target: target.id });
          },
          undefined,
          true,
        ),
        action("files.folder-open", "フォルダを開く", () => currentTree()?.folder(true), [
          "file-tree",
        ]),
        action("files.folder-close", "フォルダを閉じる", () => currentTree()?.folder(false), [
          "file-tree",
        ]),
        action(
          "files.system-open",
          "サーバーの Mac で開く",
          () => {
            void openOnServer();
          },
          ["file-tree"],
        ),
        action(
          "files.grep",
          "ファイルの中身を検索する",
          () => {
            if (requireSearchScope()) controller.openCommand("rg ");
          },
          undefined,
          true,
        ),
        action(
          "files.open-path",
          "パスを開く",
          async ({ window }) => {
            const root = currentScope();
            const line = controller.currentLine(window);
            if (!root || !line) return;
            const target = pathAtCursor(line.text, controller.currentColumn(window), root.cwd);
            if (!target) return;
            await openBeside(target.path, target.line, () =>
              openFromConversation(root, target.path, target.line),
            );
          },
          ["conversation"],
        ),
        action(
          "files.diff-question",
          "差分に質問する",
          () => controller.notify(deniedStock, "error"),
          ["file-changes"],
        ),
        action(
          "files.diff-instruct",
          "差分に指示する",
          () => controller.notify(deniedStock, "error"),
          ["file-changes"],
        ),
        controller.commands.register({
          name: "rg",
          label: "ファイルの中身を検索する",
          run: (_args, raw) => search("grep", raw),
        }),
        controller.commands.register({
          name: "files",
          label: "ファイルの名前を検索する",
          run: (_args, raw) => search("files", raw),
        }),
        controller.commands.register({
          name: "changes",
          label: "AI が変えた箇所",
          run: () => {
            const root = currentScope();
            if (root) context.openChanges(root.id);
            else controller.notify("会話を開いてから使えます", "error");
          },
        }),
        controller.commands.register({
          name: "e",
          label: "ファイルを読み直す",
          run: () => {
            const view = controller.context().view;
            const conversation = currentConversationId();
            if (sideFileViewNames.includes(view) && conversation) sideFor(conversation).reload();
            else if (view === "file-tree") currentTree()?.reload();
            else if (fileViewNames.includes(view)) currentFile()?.reload();
          },
        }),
      ];
      return () => {
        pendingFile?.abort();
        prepared = undefined;
        removers.forEach((remove) => remove());
        sideStores.forEach((store) => store.dispose());
        sideStores.clear();
        if (controller.options.openTarget === intercept) controller.options.openTarget = oldTarget;
        pendingFile?.abort();
        pendingSearch?.abort();
      };
    },
  };
}

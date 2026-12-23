import { createWorkspaceApi } from "../../lib/workspaces/api";
import { registerWorkspaceControls } from "../WorkspacePicker";
import { createWorkspaceStore } from "../../lib/workspaces/store";
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  projectPatchSchema,
  projectSettingsRevisionHeader,
  type ProjectPatch,
  type PathCandidates,
  type ProjectSettings,
} from "../../../shared/api/project";
import type { ProjectsResponse } from "../../../shared/inbox/schema";
import { attachScreenMessages } from "../../shell/MessagesWindow";
import type { Settings } from "../../../shared/settings/settings-schema";
import type { ServerMessage } from "../../../shared/ws";

import { App } from "../../App";
import { Layout } from "../../buffer/Layout";
import { createNavigation, type NavigationPort } from "../../shell/navigation";
import { BufferController } from "../../buffer/controller";
import { InboxStore } from "../../lib/inbox-store";
import { createConversationApi } from "../../lib/conversation/api";
import { createConversationWorkspace } from "../../lib/conversation/workspace";
import type { RealtimeSocket } from "../../lib/realtime";
import { createProjectSettingsApi } from "../../lib/project-settings-api";
import { parseRoute } from "../../lib/routes";
import { resolveProjectAgent } from "../../../shared/agent";
import { createSettingsStore } from "../../lib/settings-store";
import { loadSettingsScreen, registerSettingsCommands } from "../../lib/settings-workspace";
import { keyInit } from "../../items/item-window.test-support";

const first: ProjectSettings = {
  id: "p1",
  name: "shop-api",
  path: "/tmp/shop-api",
  defaultBranch: "main",
  agent: "claude",
  apiProvider: null,
  model: null,
  modelApiProvider: null,
  resolvedAgent: "claude",
  resolvedApiProvider: "default",
  resolvedModel: null,
  permissionMode: "bypassPermissions",
  settingsRevision: 0,
  stopTargetCount: 0,
};
const second: ProjectSettings = { ...first, id: "p2", name: "web", path: "/tmp/web" };
const served = (project: ProjectSettings): ProjectSettings => {
  const resolved = resolveProjectAgent(project, settingsSeed.defaultAgent);
  return {
    ...project,
    resolvedAgent: resolved.agent,
    resolvedApiProvider: resolved.apiProvider,
    resolvedModel: resolved.model,
  };
};
const settingsSeed: Settings = {
  keymap: { version: 1, entries: [] },
  runningAiCount: 0,
  backup: { schedule: "03:00", lastAt: null, lastError: null, items: [] },
  lastRestore: null,
  push: { vapidPublicKey: null },
  defaultAgent: { agent: "claude", apiProvider: "default", model: null },
  implementationSkill: null,
  harness: { repository: null, status: "none", current: null, error: null },
  improvement: {
    enabled: true,
    personalRepository: "",
    personalPaths: "",
    state: {
      lastStartedAt: null,
      lastFinishedAt: null,
      lastKind: null,
      lastFullStartedAt: null,
      criteriaCheckedAt: null,
      running: false,
      lastError: null,
      progress: null,
    },
  },
};

const listed = (entries: [string, boolean][], repository = false): PathCandidates => ({
  entries: entries.map(([name, isRepository]) => ({ name, repository: isRepository })),
  truncated: false,
  status: "listed",
  repository,
});
const directories: Record<string, PathCandidates> = {
  "~/": listed([
    ["src", false],
    ["work", false],
  ]),
  "~/src/": listed([
    ["Shop-web", true],
    ["shop-api", true],
    ["shop-notes", false],
    ["tools", false],
  ]),
  "~/src/shop-notes/": listed([["drafts", false]]),
};

const readBody = (init?: RequestInit) =>
  typeof init?.body === "string" ? JSON.parse(init.body) : undefined;

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const disposals: (() => void)[] = [];
afterEach(() => {
  cleanup();
  disposals.splice(0).forEach((dispose) => dispose());
});

async function setup(
  seed = [first],
  url = "/settings",
  responseError?: string,
  options: {
    strictMode?: boolean;
    navigation?: NavigationPort;
    active?: () => boolean;
    models?: (agent: "claude" | "codex", apiProvider?: string | null) => Promise<Response>;
    saveAgent?: (updated: ProjectSettings) => Promise<Response>;
    saveModel?: (updated: ProjectSettings) => Promise<Response>;
    readProject?: (project: ProjectSettings) => Promise<Response>;
    beforeSaveSettings?: (patch: ProjectPatch) => Promise<void> | undefined;
    saveSettings?: (updated: ProjectSettings) => Promise<Response>;
    selection?: string;
    registeredProjects?: () => Promise<{ id: string; name: string }[]>;
    defaultAgent?: Settings["defaultAgent"];
    saveDefaultAgent?: (body: Settings["defaultAgent"]) => Response | Promise<Response>;
  } = {},
) {
  const resolvedFields = (values: Pick<ProjectSettings, "agent" | "apiProvider" | "model">) => {
    const resolved = resolveProjectAgent(values, settingsSeed.defaultAgent);
    return {
      resolvedAgent: resolved.agent,
      resolvedApiProvider: resolved.apiProvider,
      resolvedModel: resolved.model,
    };
  };
  const normalize = (project: ProjectSettings): ProjectSettings => ({
    ...project,
    ...resolvedFields(project),
  });
  const details = new Map(seed.map((project) => [project.id, normalize(project)]));
  const rawSet = details.set.bind(details);
  details.set = (id: string, project: ProjectSettings) => rawSet(id, normalize(project));
  let defaultAgent = options.defaultAgent ?? settingsSeed.defaultAgent;
  const load = vi.fn(async () => ({
    ...settingsSeed,
    defaultAgent,
  }));
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    if (typeof input !== "string") throw new Error("文字列の URL を指定してください");
    const path = input;
    const method = init?.method ?? "GET";
    if (path.startsWith("/api/agents/") && path.includes("/models")) {
      const url = new URL(path, "http://localhost");
      const agent = path.includes("/agents/claude/") ? "claude" : "codex";
      const apiProvider = url.searchParams.get("apiProvider");
      return (
        options.models?.(agent, apiProvider) ??
        Response.json({
          apiProviders: [
            { id: "default", available: true },
            { id: "ollama-cloud", available: false },
          ],
          models: [],
        })
      );
    }
    if (path.startsWith("/api/path-candidates?") && method === "GET") {
      const directory = new URLSearchParams(path.split("?")[1]).get("directory") ?? "";
      return Response.json(
        directories[directory] ?? {
          entries: [],
          truncated: false,
          status: "missing",
          repository: false,
        },
      );
    }
    if (path === "/api/projects" && method === "POST") {
      const registered = readBody(init).path as string;
      if (registered === "/tmp/already-registered")
        return Response.json({ error: { message: "すでに登録されています" } }, { status: 409 });
      return Response.json({
        project: {
          id: "p3",
          name: "new",
          path: registered,
          defaultBranch: "main",
        },
        restored: false,
        notes:
          registered === "/tmp/with-notes" ? ["GitHub を使いません", "既定ブランチは main"] : [],
      });
    }
    if (path === "/api/settings/agent" && method === "PUT") {
      const body = readBody(init) as {
        agent: Settings["defaultAgent"]["agent"];
        apiProvider: Settings["defaultAgent"]["apiProvider"];
        model: string | null;
      };
      if (options.saveDefaultAgent) return options.saveDefaultAgent(body);
      defaultAgent = body;
      return Response.json(defaultAgent);
    }
    const id = path.split("/").at(-1)!;
    const detail = details.get(id);
    if (detail && method === "GET") return options.readProject?.(detail) ?? Response.json(detail);
    if (detail && method === "PATCH") {
      if (responseError)
        return Response.json({ error: { message: responseError } }, { status: 400 });
      if (readBody(init).workspaceId) {
        initial.projectIds = initial.projectIds.filter((key) => key !== id);
        other.projectIds.push(id);
        return Response.json(detail);
      }
      const {
        expectedAgent: _,
        expectedApiProvider: _provider,
        expectedResolvedAgent: _resolvedAgent,
        expectedResolvedApiProvider: _resolvedApiProvider,
        ...patch
      } = projectPatchSchema.parse(readBody(init));
      const pending = options.beforeSaveSettings?.(patch);
      if (pending) await pending;
      const latest = details.get(id)!;
      const merged = { ...latest, ...patch };
      if (patch.agent === null) {
        merged.apiProvider = null;
        merged.model = null;
        merged.modelApiProvider = null;
      } else {
        if (
          patch.agent !== undefined &&
          patch.agent !== latest.agent &&
          patch.model === undefined
        ) {
          merged.model = null;
          merged.modelApiProvider = null;
        }
        if (patch.apiProvider !== undefined) {
          merged.model = patch.apiProvider === "ollama-cloud" ? "deepseek-v4.1-flash:1214" : null;
          merged.modelApiProvider = patch.apiProvider === "ollama-cloud" ? "ollama-cloud" : null;
        }
        if (patch.model !== undefined) {
          const projectProvider =
            merged.apiProvider ??
            (settingsSeed.defaultAgent.agent === "claude"
              ? (settingsSeed.defaultAgent.apiProvider ?? "default")
              : "default");
          merged.modelApiProvider =
            patch.model === null ? null : merged.agent === "codex" ? null : projectProvider;
        }
      }
      const updated = {
        ...merged,
        ...resolvedFields(merged),
        settingsRevision: latest.settingsRevision + 1,
      };
      if (patch.agent !== undefined && options.saveAgent) return options.saveAgent(updated);
      if (patch.agent === undefined && patch.model !== undefined && options.saveModel)
        return options.saveModel(updated);
      details.set(id, updated);
      return options.saveSettings?.(updated) ?? Response.json(updated);
    }
    if (detail && method === "DELETE") {
      details.delete(id);
      return Response.json({ stoppedConversationIds: [] });
    }
    if (path.startsWith("/api/projects/") && method === "GET")
      return Response.json({ error: { message: "プロジェクトが見つかりません" } }, { status: 404 });
    throw new Error(`${method} ${path}`);
  });
  const notify = vi.fn();
  const store = createSettingsStore(
    {
      load,
      replace: async (entries) => ({ version: 1, entries }),
      saveHarness: async () => {},
      refreshHarness: async () => settingsSeed.harness,
      saveImprovement: async () => {},
      saveDefaultAgent: async (input) => {
        const response = await fetcher("/api/settings/agent", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        });
        const data: unknown = await response.json().catch(() => null);
        if (!response.ok)
          throw new Error(
            (data as { error?: { message?: string } } | null)?.error?.message ??
              "全体の AI の設定を保存できませんでした。",
          );
        defaultAgent = data as Settings["defaultAgent"];
      },
      saveImplementationSkill: async () => {},
    },
    (error) => notify(error instanceof Error ? error.message : error, "error"),
  );
  const projectIndex = async (): Promise<ProjectsResponse> => ({
    homeTerminals: [],
    urgent: [],
    projects: [...details.values()].map(({ id, name }, index) => ({
      id,
      name,
      colorIndex: index,
      counts: { decision: 0, instruction: 0, working: 0 },
      conversations:
        id === second.id ? [{ id: "c2", title: "web work", sign: "working", unread: false }] : [],
      terminals: [],
    })),
  });
  const inbox = new InboxStore(
    {
      projects: projectIndex,
      inbox: async () => ({ columns: [] }),
      saveBoardColumns: async (columns) => ({ columns }),
      saveProjectOrder: async (projectIds) => ({ projectIds }),
    },
    { now: Date.now, schedule: () => () => {}, storage: window.sessionStorage },
  );
  const navigate = vi.fn();
  let destinationMessages: ReturnType<typeof attachScreenMessages> | undefined;
  const controller = new BufferController({ keymap: store.keymap, url, navigate, notify });
  const socket: RealtimeSocket = {
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send() {},
    close() {},
  };
  const conversation = createConversationWorkspace(
    createConversationApi(fetcher),
    controller,
    { id: () => "fixture-id", clientId: "fixture", now: Date.now, schedule: () => () => {} },
    () => socket,
    { inbox, settingsChanged: store.refreshInBackground },
  );
  const initial = {
    id: "01J0000000000000000000000W",
    name: "仕事",
    projectIds: [...details.keys(), "p3"],
  };
  const other = {
    id: "00000000000000000000000001",
    name: "個人開発",
    projectIds: new Array<string>(),
  };
  const workspaces = createWorkspaceStore({
    api: {
      list: async () => [initial, other],
      create: async () => other,
      contains: async () => true,
      homeTerminal: async () => false,
    },
    storage: { getItem: () => options.selection ?? initial.id, setItem: () => {} },
    display: (next) => {
      if (next?.reset) navigate(next.url);
      if (next?.reset)
        destinationMessages = attachScreenMessages(new BufferController(), () => 0, next);
    },
  });
  await workspaces.open(url);
  const projects = {
    schedule: (fn: () => void, ms: number) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    workspaces,
    api: createProjectSettingsApi(fetcher, options.active),
    projects: inbox.projects,
    registeredProjects:
      options.registeredProjects ??
      (async () => [...details.values()].map(({ id, name }) => ({ id, name }))),
    subscribeInbox: (receive: (message?: ServerMessage) => void) =>
      conversation.subscribeChanges("inbox", receive),
  };
  disposals.push(
    registerWorkspaceControls(controller, workspaces, projects.api, createWorkspaceApi(fetcher)),
  );
  const stopCommands = registerSettingsCommands(controller, projects);
  const stopRealtime = conversation.start();
  socket.onopen?.();
  disposals.push(stopRealtime, stopCommands);
  let page;
  if (options.navigation) {
    page = (
      <App
        controller={controller}
        navigation={options.navigation}
        loadScreen={(route) => loadSettingsScreen(route, controller, store, () => "", projects)!}
      />
    );
  } else {
    const rendered = await loadSettingsScreen(
      parseRoute(url),
      controller,
      store,
      () => "",
      projects,
    );
    if (rendered?.kind !== "ready") throw new Error("設定の画面を開けない");
    page = <Layout controller={controller} main={rendered.content} />;
  }
  const swrConfig = { provider: () => new Map(), dedupingInterval: 0 };
  const view = (shown: boolean) => {
    const content = <SWRConfig value={swrConfig}>{shown ? page : null}</SWRConfig>;
    return options.strictMode ? <StrictMode>{content}</StrictMode> : content;
  };
  let rerender!: ReturnType<typeof render>["rerender"];
  await act(async () => {
    ({ rerender } = render(view(true)));
  });
  const buffer = () => screen.getByRole("region", { name: "設定" });
  const rows = () => Array.from(buffer().querySelectorAll<HTMLElement>(".pr-row"));
  const press = async (key: string) => {
    await act(async () => {
      const target = document.activeElement!;
      fireEvent.keyDown(target, keyInit(key));
      fireEvent.keyUp(target, keyInit(key));
    });
  };
  if (!url.includes("project="))
    await act(async () => fireEvent.click(screen.getAllByRole("tab")[1]));
  const select = async (name: string) => {
    const control = await within(buffer()).findByRole("button", { name });
    act(() => control.focus());
    expect(control).toHaveFocus();
  };
  const rawWrites = () =>
    fetcher.mock.calls.flatMap(([path, init]) =>
      typeof path === "string" && init?.method && init.method !== "GET"
        ? [
            {
              path,
              method: init.method,
              body: readBody(init),
            },
          ]
        : [],
    );
  const writes = () =>
    rawWrites().map((write) => {
      if (write.method !== "PATCH" || write.body === null || typeof write.body !== "object")
        return write;
      const {
        expectedResolvedAgent: _a,
        expectedResolvedApiProvider: _p,
        ...body
      } = write.body as Record<string, unknown>;
      return { ...write, body };
    });
  const receive = (message: ServerMessage) => socket.onmessage?.({ data: JSON.stringify(message) });
  let inboxSeq = 0;
  const inboxChanged = (ids: string[]) =>
    receive({ topic: "inbox", seq: ++inboxSeq, type: "changed", payload: { project_ids: ids } });
  const typeAndSave = async (value: string) => {
    const editor = screen.getByRole("textbox", { name: controller.snapshot().prompt!.label });
    await act(async () => {
      fireEvent.change(editor, { target: { value } });
      fireEvent.keyDown(editor, { key: "Enter" });
    });
  };
  const writeField = async (label: string, value: string) => {
    const input = screen.getByRole("textbox", { name: label });
    await act(async () => {
      fireEvent.change(input, { target: { value } });
      fireEvent.keyDown(input, { key: "Enter" });
    });
  };
  const choose = async (label: string, option: string) => {
    await select(label);
    await press("Enter");
    await act(async () => fireEvent.click(screen.getByRole("menuitemradio", { name: option })));
  };
  return {
    controller,
    load,
    async reopen() {
      await act(async () => rerender(view(false)));
      await act(async () => rerender(view(true)));
    },
    writeField,
    choose,
    navigate,
    notify,
    destinationNotice: () =>
      destinationMessages?.messages.snapshot().map(({ text, kind }) => [text, kind]),
    workspaces,
    details,
    fetcher,
    refreshProjects: inbox.projects.refresh.bind(inbox.projects),
    inboxChanged,
    store,
    rows,
    buffer,
    press,
    select,
    typeAndSave,
    writes,
    rawWrites,
  };
}

it("値の欄で選択肢を選ぶか値を書くと、その項目だけを API の値に直して PATCH で保存する", async () => {
  const app = await setup();
  await app.select("許可の扱い");
  await app.press("Enter");
  const permissionOptions = screen.getByRole("menu", { name: "許可の扱いの選択肢" });
  expect(within(permissionOptions).getByRole("menuitemradio", { checked: true }).textContent).toBe(
    "確認しない (bypassPermissions)",
  );
  await app.press("j");
  await app.press("Enter");
  await waitFor(() => expect(app.buffer()).toHaveTextContent("編集だけ確認しない (acceptEdits)"));
  expect(app.notify.mock.calls).toEqual([]);

  await app.select("名前");
  await app.press("Enter");
  await app.writeField("名前", "shop-api2");
  await app.choose("モデル", "opus");
  await app.choose("モデル", "全体の設定と同じ (opus)");
  await app.select("既定ブランチ");
  await app.press("Enter");
  await app.writeField("既定ブランチ", "trunk");
  expect(app.writes()).toEqual(
    [
      { permissionMode: "acceptEdits" },
      { name: "shop-api2" },
      { model: "opus", expectedAgent: "claude", expectedApiProvider: null },
      { model: null, expectedAgent: "claude", expectedApiProvider: null },
      { defaultBranch: "trunk" },
    ].map((body) => ({ path: "/api/projects/p1", method: "PATCH", body })),
  );
  expect(document.querySelectorAll(".cm-editor")).toHaveLength(0);
});

it("API エラーでも欄を書いたままにして再送できる", async () => {
  const app = await setup([first], "/settings", "名前を変更できませんでした");
  await app.select("名前");
  await app.press("Enter");
  await app.writeField("名前", "testing");
  expect(app.writes()).toEqual([
    { method: "PATCH", path: "/api/projects/p1", body: { name: "testing" } },
  ]);
  expect(app.notify).toHaveBeenLastCalledWith("名前を変更できませんでした", "error");
  expect(screen.getByRole("textbox", { name: "名前" })).toHaveValue("testing");
  await app.writeField("名前", "testing2");
  expect(app.writes()).toEqual([
    { method: "PATCH", path: "/api/projects/p1", body: { name: "testing" } },
    { method: "PATCH", path: "/api/projects/p1", body: { name: "testing2" } },
  ]);
});

it("設計順に値と操作を並べ、パスと読み取り専用の値を編集しない", async () => {
  const app = await setup();
  await app.select("このプロジェクトの登録を解除する");
  expect(app.rows().map((row) => row.firstElementChild?.textContent)).toEqual([
    "エージェント",
    "API プロバイダー",
    "モデル",
    "許可の扱い",
    "名前",
    "ワークスペース",
    "パス",
    "既定ブランチ",
    "利用量を見る",
    "プロジェクトを登録する",
    "このプロジェクトの登録を解除する",
  ]);
  for (const text of [first.path]) {
    const value = screen.getByText(text);
    expect(value.closest("button,input")).toBeNull();
    fireEvent.click(value);
    expect(app.controller.snapshot().prompt).toBeNull();
    expect(screen.getAllByRole("textbox").map((input) => input.getAttribute("aria-label"))).toEqual(
      ["設定を検索"],
    );
  }
  expect(app.writes()).toEqual([]);
});

it("最新の停止対象件数とファイルを消さないことを確認に示し、y で解除する", async () => {
  const app = await setup();
  await app.select("このプロジェクトの登録を解除する");
  app.details.set(first.id, { ...first, stopTargetCount: 2 });
  await app.press("Enter");
  const confirm = await screen.findByLabelText("操作の確認");
  expect(confirm).toHaveTextContent("AI を止める会話 2 件");
  expect(confirm).toHaveTextContent("ファイルは消しません");
  await act(async () => app.controller.answer(new KeyboardEvent("keydown", { key: "n" })));
  expect(app.writes()).toEqual([]);
  await app.press("Enter");
  await screen.findByLabelText("操作の確認");
  await act(async () => app.controller.answer(new KeyboardEvent("keydown", { key: "y" })));
  await waitFor(() =>
    expect(app.writes()).toEqual([{ method: "DELETE", path: "/api/projects/p1", body: undefined }]),
  );
  expect(app.notify.mock.calls).toEqual([]);
});

it("登録がなければ空の案内と登録の操作を出す", async () => {
  const app = await setup([]);
  expect(screen.getByText("プロジェクトはまだありません")).toBeVisible();
  await app.select("プロジェクトを登録する");
  await app.press("Enter");
  await act(async () => {
    fireEvent.keyDown(screen.getByRole("button", { name: "登録先のワークスペース" }), {
      key: "Enter",
    });
  });
  const input = await screen.findByRole("textbox", { name: "プロジェクトのパス" });
  await app.typeAndSave("/tmp/already-registered");
  expect(app.notify).toHaveBeenLastCalledWith("すでに登録されています", "error");
  expect(input).toHaveValue("/tmp/already-registered");
  expect(app.navigate).not.toHaveBeenCalled();
});

it.each([
  { path: "/tmp/new-project", notices: [] },
  {
    path: "/tmp/with-notes",
    notices: [["GitHub を使いません / 既定ブランチは main", "info"]],
  },
])(
  "$path を登録すると、応答の notes があるときだけ「 / 」でつないでメッセージに出す",
  async ({ path, notices }) => {
    const app = await setup([]);
    await app.select("プロジェクトを登録する");
    await app.press("Enter");
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("button", { name: "登録先のワークスペース" }), {
        key: "Enter",
      });
    });
    await screen.findByRole("textbox", { name: "プロジェクトのパス" });
    await app.typeAndSave(path);
    await waitFor(() => expect(app.navigate).toHaveBeenCalledWith("/settings?project=p3"));
    expect(app.destinationNotice()).toEqual(notices);
    expect(app.notify.mock.calls).toEqual([]);
  },
);

async function openRegistration(app: Awaited<ReturnType<typeof setup>>) {
  await app.select("プロジェクトを登録する");
  await app.press("Enter");
  await act(async () => {
    fireEvent.keyDown(screen.getByRole("button", { name: "登録先のワークスペース" }), {
      key: "Enter",
    });
  });
  const input = await screen.findByRole<HTMLInputElement>("textbox", {
    name: "プロジェクトのパス",
  });
  const key = (key: string, ctrlKey = false) =>
    act(async () => {
      fireEvent.keyDown(input, { key, ctrlKey });
    });
  const type = (text: string) =>
    act(async () => fireEvent.change(input, { target: { value: input.value + text } }));
  const rows = () =>
    within(screen.getByRole("listbox", { name: "補完の候補の一覧" }))
      .getAllByRole("option")
      .map(
        (option) =>
          `${option.getAttribute("aria-selected") === "true" ? ">" : " "}${option.firstElementChild?.textContent}`,
      );
  const listedRows = async (expected: string[]) => {
    await waitFor(() => expect(rows()).toEqual(expected));
    return rows();
  };
  return { input, key, type, rows, listedRows };
}

it("（US-001）登録の入力欄を開くと、ホームディレクトリの直下のディレクトリが候補のウィンドウに並び、打った文字で絞られる。Ctrl+n で選んで Enter を押すと、そのパスが入り、Git のリポジトリでなければその中のディレクトリが続けて並ぶ", async () => {
  const app = await setup([]);
  const registration = await openRegistration(app);
  const opened = await registration.listedRows([">~/src/", " ~/work/"]);
  await registration.type("~/src/sh");
  const narrowed = await registration.listedRows([
    ">~/src/shop-api/",
    " ~/src/shop-notes/",
    " ~/src/Shop-web/",
  ]);
  await registration.key("n", true);
  const chosen = registration.rows();
  await registration.key("Enter");
  const inner = await registration.listedRows([">~/src/shop-notes/drafts/"]);
  expect({
    opened,
    narrowed,
    chosen,
    text: registration.input.value,
    inner,
    writes: app.writes(),
    listings: app.fetcher.mock.calls.flatMap(([path]) =>
      typeof path === "string" && path.startsWith("/api/path-candidates") ? [path] : [],
    ),
  }).toEqual({
    opened: [">~/src/", " ~/work/"],
    narrowed: [">~/src/shop-api/", " ~/src/shop-notes/", " ~/src/Shop-web/"],
    chosen: [" ~/src/shop-api/", ">~/src/shop-notes/", " ~/src/Shop-web/"],
    text: "~/src/shop-notes/",
    inner: [">~/src/shop-notes/drafts/"],
    writes: [],
    listings: ["~/", "~/src/", "~/src/shop-notes/"].map(
      (directory) => `/api/path-candidates?directory=${encodeURIComponent(directory)}`,
    ),
  });
});

it("（US-001）登録の入力欄で Git のリポジトリの候補を ↓ で選んで Enter を押すと、ウィンドウが閉じ、もう一度 Enter を押すとそのリポジトリが登録される", async () => {
  const app = await setup([]);
  const registration = await openRegistration(app);
  await registration.type("~/src/s");
  await registration.listedRows([">~/src/shop-api/", " ~/src/shop-notes/", " ~/src/Shop-web/"]);
  await registration.key("ArrowDown");
  await registration.key("ArrowDown");
  await registration.key("Enter");
  const accepted = {
    text: registration.input.value,
    window: screen.queryByLabelText("補完の候補"),
  };
  await registration.key("Enter");
  await waitFor(() => expect(app.navigate).toHaveBeenCalledWith("/settings?project=p3"));
  expect({ accepted, writes: app.writes() }).toEqual({
    accepted: { text: "~/src/Shop-web/", window: null },
    writes: [
      {
        method: "POST",
        path: "/api/projects",
        body: { path: "~/src/Shop-web/", workspaceId: "01J0000000000000000000000W" },
      },
    ],
  });
});

it("プロジェクトの配信で、そのプロジェクトの設定を読み直す", async () => {
  const app = await setup();
  app.details.set(first.id, { ...first, model: "sonnet", settingsRevision: 2 });
  const reads = app.fetcher.mock.calls.length;
  await act(async () => app.inboxChanged(["unrelated"]));
  expect(app.fetcher.mock.calls.length).toBe(reads);
  await act(async () => app.inboxChanged([first.id]));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "モデル" })).toHaveTextContent("sonnet"),
  );
});

it("名前の指定と現在の会話から設定を開き、利用量へ移る", async () => {
  const app = await setup([first, second], "/settings?project=p2");
  expect(await screen.findByRole("tab", { name: "web", selected: true })).toBeVisible();
  await act(async () => app.controller.command(":set shop-api"));
  expect(app.navigate).toHaveBeenLastCalledWith("/settings?project=p1");
  app.controller.options.url = "/conversations/c2";
  await act(async () => app.controller.command(":set"));
  expect(app.navigate).toHaveBeenLastCalledWith("/settings?project=p2");
  await app.select("利用量を見る");
  await app.press("Enter");
  expect(app.navigate).toHaveBeenLastCalledWith("/usage");
});

it("ツリー先頭が変わると、対象を明記した解除確認を解除し、古い対象を削除しない", async () => {
  const app = await setup([second]);
  await app.select("このプロジェクトの登録を解除する");
  await app.press("Enter");
  expect(await screen.findByLabelText("操作の確認")).toHaveTextContent(`「${second.name}」`);

  await act(async () => {
    app.details.clear();
    app.details.set(first.id, first);
    app.details.set(second.id, second);
    await app.refreshProjects();
  });
  expect(await screen.findByRole("tab", { name: first.name, selected: true })).toBeVisible();
  expect(screen.queryByLabelText("操作の確認")).not.toBeInTheDocument();
  await app.press("y");
  expect(app.writes()).toEqual([]);
});

it("解除の件数を待つ間に値を書き始めると、後から届いた確認は表示しない", async () => {
  const app = await setup();
  await app.select("このプロジェクトの登録を解除する");
  let release!: (response: Response) => void;
  app.fetcher.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      release = resolve;
    }),
  );
  await app.press("Enter");
  await app.select("名前");
  await app.press("Enter");
  const editor = await screen.findByRole("textbox", { name: "名前" });
  await act(async () => release(Response.json({ ...first, stopTargetCount: 2 })));

  expect(editor).toHaveFocus();
  expect(screen.queryByLabelText("操作の確認")).not.toBeInTheDocument();
  expect(app.writes()).toEqual([]);
});

it("旧プロジェクトの欄を書いているあいだに先頭が替わると、書きかけの欄を閉じて新しい先頭の値に書き込まない", async () => {
  const app = await setup([second]);
  await app.select("名前");
  await app.press("Enter");
  const input = await screen.findByRole("textbox", { name: "名前" });
  expect(input).toHaveFocus();
  fireEvent.change(input, { target: { value: "renamed" } });

  await act(async () => {
    app.details.clear();
    app.details.set(first.id, first);
    app.details.set(second.id, second);
    await app.refreshProjects();
  });
  await waitFor(() =>
    expect(screen.getByRole("tab", { name: first.name, selected: true })).toBeVisible(),
  );

  expect(screen.queryByRole("textbox", { name: "名前" })).toBeNull();
  expect(app.writes()).toEqual([]);
  expect(app.buffer()).toHaveTextContent(`名前 ${first.name}`);
});

it("明示 URL の対象が解除されたら、別の対象を表示せずその編集欄を閉じる", async () => {
  const app = await setup([first, second], "/settings?project=p2");
  await app.select("許可の扱い");
  await app.press("Enter");
  expect(screen.getByRole("menu", { name: "許可の扱いの選択肢" })).toBeVisible();

  await act(async () => {
    app.details.delete(second.id);
    app.inboxChanged([second.id]);
    await app.refreshProjects();
  });

  expect(await screen.findByRole("alert")).toHaveTextContent("プロジェクトが見つかりません");
  expect(screen.queryByRole("menu", { name: "許可の扱いの選択肢" })).not.toBeInTheDocument();
  expect(app.controller.snapshot().field).toBeNull();
  expect(screen.queryByRole("tab", { name: first.name })).not.toBeInTheDocument();
  expect(app.navigate).not.toHaveBeenCalled();
});

it.each([{ keys: ["k", "j"], mode: "NORMAL", operation: "カーソルを元の行へ戻す" }])(
  "件数を待つ間に別の操作を始めると確認を出さない ($operation)",
  async ({ keys, mode }) => {
    const app = await setup();
    await app.select("このプロジェクトの登録を解除する");
    let release!: (response: Response) => void;
    app.fetcher.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        release = resolve;
      }),
    );
    await app.press("Enter");
    for (const key of keys) await app.press(key);
    expect(app.controller.snapshot().mode).toBe(mode);
    await act(async () => release(Response.json({ ...first, stopTargetCount: 2 })));

    expect(screen.queryByLabelText("操作の確認")).not.toBeInTheDocument();
    await app.press("y");
    expect(app.writes()).toEqual([]);
  },
);

it.each([
  { action: "カーソルで選んだ値を確定する", next: ["astra", "sol"], saved: "sol" },
  { action: "カーソルが指す値が消える", next: ["astra"], saved: null },
])("開いたモデル一覧を読み直しても別の値を保存しない ($action)", async ({ next, saved }) => {
  let answer!: (response: Response) => void;
  let reads = 0;
  const list = (ids: string[]) =>
    Response.json({
      apiProviders: [],
      models: ids.map((id) => ({ id, displayName: id, isDefault: false })),
    });
  const app = await setup([{ ...first, agent: "codex", model: "sol" }], "/settings", undefined, {
    models: async (agent) =>
      agent === "claude"
        ? Response.json({ apiProviders: [], models: [] })
        : reads++ === 0
          ? list(["sol"])
          : new Promise((resolve) => {
              answer = resolve;
            }),
  });
  await app.select("モデル");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "モデル" })).toHaveTextContent("sol"),
  );
  await waitFor(() => expect(reads).toBe(1));
  await app.press("Enter");
  expect(screen.getByRole("menuitemradio", { name: "sol" })).toHaveFocus();

  await act(async () => answer(list(next)));
  if (saved === null) {
    expect(screen.getByRole("menu", { name: "モデルの選択肢" })).toBeVisible();
    expect(
      screen.getByRole("menuitemradio", { name: "sol (新しい選択には使えません)" }),
    ).toBeDisabled();
    expect(app.writes()).toEqual([]);
  } else {
    await app.press("Enter");
    expect(app.writes()).toEqual([
      {
        path: "/api/projects/p1",
        method: "PATCH",
        body: { model: saved, expectedAgent: "codex", expectedApiProvider: null },
      },
    ]);
  }
});

it("切断中に設定を開き直すと、選んだプロジェクトの最後の設定だけを表示する", async () => {
  const url = "/settings?project=p1";
  const navigation = createNavigation(parseRoute(url), () => {});
  const readProject = vi.fn(async (project: ProjectSettings) => Response.json(project));
  const app = await setup([first, second], url, undefined, { navigation, readProject });
  expect(await screen.findByText("shop-api", { exact: true, selector: "button" })).toBeVisible();
  await act(async () => navigation.navigate("/settings?project=p2"));
  expect(await screen.findByText("web", { exact: true, selector: "button" })).toBeVisible();

  app.load.mockRejectedValueOnce(new Error("設定を取得できません"));
  readProject.mockRejectedValueOnce(new Error("プロジェクトを取得できません"));
  await act(async () => navigation.navigate(url));

  expect(screen.getByRole("alert").textContent).toBe("設定を取得できません");
  expect(screen.getByText("shop-api", { exact: true, selector: "button" })).toBeVisible();
  expect(screen.queryByText("web", { exact: true, selector: "button" })).toBeNull();
});

it("別画面で配信の取得結果を受け取ってから切断したら、開き直した設定には新しい許可の扱いが残る", async () => {
  const url = "/settings?project=p1";
  const navigation = createNavigation(parseRoute(url), () => {});
  const broadcast = deferredResponse();
  const readProject = vi.fn(async (project: ProjectSettings) => Response.json(project));
  const app = await setup([first], url, undefined, { navigation, readProject });
  await app.select("許可の扱い");
  readProject.mockReturnValueOnce(broadcast.promise);
  await act(async () => app.inboxChanged([first.id]));
  await act(async () => navigation.navigate("/help"));
  await act(async () =>
    broadcast.resolve(Response.json({ ...first, permissionMode: "default", settingsRevision: 1 })),
  );
  app.load.mockRejectedValueOnce(new Error("設定を取得できません"));
  readProject.mockRejectedValueOnce(new Error("プロジェクトを取得できません"));
  await act(async () => navigation.navigate(url));

  expect(screen.getByRole("alert").textContent).toBe("設定を取得できません");
  expect(screen.getByText("毎回確認する (default)")).toBeVisible();
});

it("設定を開き直すと Codex のモデル一覧の過去の失敗を消し、新しい失敗は表示する", async () => {
  const fresh = deferredResponse();
  const retry = deferredResponse();
  const error = "Codex のモデルの一覧を読めませんでした:";
  const previousFailure = `${error} 以前の取得に失敗しました`;
  const currentFailure = `${error} 今回の取得に失敗しました`;
  const failed = (message: string) => Response.json({ error: { message } }, { status: 502 });
  const codexModels = vi
    .fn<() => Promise<Response>>()
    .mockResolvedValueOnce(failed(previousFailure))
    .mockReturnValueOnce(fresh.promise)
    .mockReturnValue(retry.promise);
  const app = await setup([{ ...first, agent: "codex", model: "sol" }], "/settings", undefined, {
    models: async (agent) =>
      agent === "claude" ? Response.json({ apiProviders: [], models: [] }) : codexModels(),
  });
  expect(await screen.findByText(previousFailure)).toBeVisible();

  await app.reopen();
  await waitFor(() => expect(codexModels).toHaveBeenCalledTimes(2));

  expect(screen.queryByText(previousFailure)).not.toBeInTheDocument();
  await act(async () => fresh.resolve(failed(currentFailure)));
  expect(screen.getByText(currentFailure)).toBeVisible();
  await app.select("モデル");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "モデル" })).toHaveTextContent("sol"),
  );
  await app.press("Enter");
  expect(screen.getAllByRole("menuitemradio").map((option) => option.textContent)).toEqual([
    "全体の設定と同じ (sol)",
    "sol",
  ]);
  await act(async () => {
    retry.resolve(
      Response.json({
        apiProviders: [],
        models: [{ id: "sol", displayName: "Sol", isDefault: true }],
      }),
    );
  });
  expect(screen.queryByText(currentFailure)).not.toBeInTheDocument();
});

it("別画面の設定を読んだ後にエージェントの保存が成功したら、読み直しに失敗しても両方を表示する", async () => {
  const response = deferredResponse();
  let failRead = false;
  const app = await setup([{ ...first, model: "sonnet" }], "/settings", undefined, {
    readProject: async (project) =>
      failRead ? new Response(null, { status: 503 }) : Response.json(project),
    saveAgent: () => response.promise,
  });

  await app.choose("エージェント", "Codex");
  const observed = {
    ...first,
    settingsRevision: 1,
    model: "sonnet",
    permissionMode: "default" as const,
  };
  await act(async () => {
    app.details.set(first.id, observed);
    app.inboxChanged([first.id]);
  });
  expect(screen.getByText("毎回確認する (default)", { exact: true })).toBeVisible();

  const saved = served({ ...observed, settingsRevision: 2, agent: "codex" as const, model: null });
  failRead = true;
  await act(async () => {
    app.details.set(first.id, saved);
    response.resolve(Response.json(saved));
  });

  expect(screen.getByText("Codex", { exact: true })).toBeVisible();
  expect(screen.getByText(/^全体の設定と同じ/)).toBeVisible();
  expect(screen.getByText("毎回確認する (default)", { exact: true })).toBeVisible();
});

it("同じ欄の二つの保存が発行の逆順で確定したら、後で確定した値を表示する", async () => {
  let commitFirstSave!: () => void;
  const canCommit = new Promise<void>((resolve) => (commitFirstSave = resolve));
  let failRead = false;
  const app = await setup([first], "/settings", undefined, {
    readProject: async (project) =>
      failRead ? new Response(null, { status: 503 }) : Response.json(project),
    beforeSaveSettings: (patch) => (patch.permissionMode === "default" ? canCommit : undefined),
  });

  failRead = true;
  await app.choose("許可の扱い", "毎回確認する (default)");
  await app.reopen();
  await app.choose("許可の扱い", "編集だけ確認しない (acceptEdits)");
  expect(screen.getByText("編集だけ確認しない (acceptEdits)", { exact: true })).toBeVisible();

  await act(async () => commitFirstSave());

  expect(screen.getByText("毎回確認する (default)", { exact: true })).toBeVisible();
});

it("再登録した設定を読んだ後に解除時の応答が届いても、設定を表示し続ける", async () => {
  const removed = deferredResponse();
  const app = await setup();
  app.fetcher.mockReturnValueOnce(removed.promise);
  await act(async () => app.inboxChanged([first.id]));

  await act(async () => {
    app.details.set(first.id, { ...first, settingsRevision: 2 });
    app.inboxChanged([first.id]);
  });
  expect(screen.getByText("Claude Code", { exact: true })).toBeVisible();

  await act(async () =>
    removed.resolve(
      new Response(null, {
        status: 404,
        headers: { [projectSettingsRevisionHeader]: "1" },
      }),
    ),
  );

  expect(screen.getByText("Claude Code", { exact: true })).toBeVisible();
});

it("モデルの保存が競合で断られたら、変更通知がなくても現在のエージェントを表示する", async () => {
  const message = "エージェントが変更されました。モデルを選び直してください。";
  const app = await setup([first], "/settings", undefined, {
    saveModel: async () => Response.json({ error: { message } }, { status: 409 }),
  });
  await app.select("モデル");
  await app.press("Enter");
  app.details.set(first.id, { ...first, agent: "codex", settingsRevision: 1 });

  await act(async () => fireEvent.click(screen.getByRole("menuitemradio", { name: "opus" })));

  expect(app.writes().map(({ body }) => body)).toEqual([
    { model: "opus", expectedAgent: "claude", expectedApiProvider: null },
  ]);
  expect(app.buffer()).toHaveTextContent("モデル 全体の設定と同じ");
  expect(app.notify).toHaveBeenCalledWith(message, "error");
});

it.each(["候補で確定する", "保留を確定する"])(
  "変更通知から設定を読み直す間に旧エージェントのモデルを送らない (%s)",
  async (operation) => {
    const refresh = deferredResponse();
    const app = await setup([first], "/settings", undefined, {
      readProject: async (project) =>
        project.agent === "codex" ? refresh.promise : Response.json(project),
    });
    await app.select("モデル");
    if (operation === "候補で確定する") {
      await app.press("Enter");
      await app.press("j");
    } else {
      await app.press("<C-a>");
    }

    const switched = { ...first, agent: "codex" as const };
    await act(async () => {
      app.details.set(first.id, switched);
      app.inboxChanged([first.id]);
    });
    await app.press(operation === "候補で確定する" ? "Enter" : "j");

    expect(app.writes()).toEqual([]);

    await act(async () => refresh.resolve(Response.json(switched)));

    expect(app.buffer()).toHaveTextContent("モデル 全体の設定と同じ");
    expect(app.writes()).toEqual([]);
  },
);

it.each([
  { timing: "最新の読み直しの前に確定", whileReading: true },
  { timing: "最新の読み直しの後に確定", whileReading: false },
])(
  "前の読み直しが返らなくても、最新のエージェントが同じならモデルを保存する ($timing)",
  async ({ whileReading }) => {
    const earlierRead = deferredResponse();
    const latestRead = deferredResponse();
    const initial = { ...first, model: "sonnet" };
    const latest = { ...initial, settingsRevision: 2, permissionMode: "default" as const };
    const app = await setup([initial]);

    app.fetcher.mockReturnValueOnce(earlierRead.promise);
    await act(async () => app.inboxChanged([first.id]));
    if (whileReading) {
      await app.select("モデル");
      await app.press("<C-x>");
      await app.press("j");
    }

    app.fetcher.mockReturnValueOnce(latestRead.promise);
    await act(async () => {
      app.details.set(first.id, latest);
      app.inboxChanged([first.id]);
    });
    expect(app.writes()).toEqual([]);

    await act(async () => latestRead.resolve(Response.json(latest)));
    expect(app.buffer()).toHaveTextContent("許可の扱い 毎回確認する (default)");
    if (!whileReading) {
      await app.select("モデル");
      await app.press("<C-x>");
      await app.press("j");
    }

    expect(app.writes().map(({ body }) => body)).toEqual([
      { model: "opus", expectedAgent: "claude", expectedApiProvider: null },
    ]);
    expect(app.buffer()).toHaveTextContent("モデル opus");
  },
);

it("前の読み直しが失敗しても、最新の読み直しでエージェントを確認するまでモデルを送らない", async () => {
  const earlierRead = deferredResponse();
  const latestRead = deferredResponse();
  const app = await setup([{ ...first, model: "sonnet" }]);

  app.fetcher.mockReturnValueOnce(earlierRead.promise);
  await act(async () => app.inboxChanged([first.id]));

  const switched = { ...first, agent: "codex" as const, settingsRevision: 2 };
  app.fetcher.mockReturnValueOnce(latestRead.promise);
  await act(async () => {
    app.details.set(first.id, switched);
    app.inboxChanged([first.id]);
  });
  await act(async () => earlierRead.resolve(new Response(null, { status: 503 })));
  await app.select("モデル");
  await app.press("<C-x>");
  await app.press("j");
  expect(app.writes()).toEqual([]);

  await act(async () => latestRead.resolve(Response.json(switched)));
  expect(app.buffer()).toHaveTextContent("モデル 全体の設定と同じ");
  expect(app.writes()).toEqual([]);
});

it("通知後の最新の読み直しが失敗したら、待たせていたモデルの確定を取り消す", async () => {
  const earlierRead = deferredResponse();
  const latestRead = deferredResponse();
  const app = await setup();

  app.fetcher.mockReturnValueOnce(earlierRead.promise);
  await act(async () => app.inboxChanged([first.id]));
  await app.select("モデル");
  await app.press("Enter");
  await act(async () => fireEvent.click(screen.getByRole("menuitemradio", { name: "opus" })));

  app.fetcher.mockReturnValueOnce(latestRead.promise);
  await act(async () => app.inboxChanged([first.id]));
  await act(async () => latestRead.resolve(new Response(null, { status: 503 })));
  expect(app.buffer()).toHaveTextContent(
    "エージェントを確認できませんでした。モデルを選び直してください。",
  );
  expect(app.buffer()).toHaveTextContent("モデル 全体の設定と同じ");
  expect(app.writes()).toEqual([]);

  const switched = { ...first, agent: "codex", settingsRevision: 2 };
  await act(async () => earlierRead.resolve(Response.json(switched)));
  expect(app.buffer()).toHaveTextContent("モデル 全体の設定と同じ");
  expect(app.writes()).toEqual([]);
});

it("確認に失敗したら、まだ送信待ちに入っていない Ctrl+x のモデル変更も取り消す", async () => {
  const app = await setup([{ ...first, model: "sonnet" }]);
  const failedRead = deferredResponse();
  app.fetcher.mockReturnValueOnce(failedRead.promise);
  await act(async () => app.inboxChanged([first.id]));

  await app.select("モデル");
  await app.press("<C-x>");
  expect(app.buffer()).toHaveTextContent("モデル opus");
  await act(async () => failedRead.resolve(new Response(null, { status: 503 })));

  expect(app.buffer()).toHaveTextContent("モデル sonnet");
  await app.press("j");
  expect(app.writes()).toEqual([]);
});

it.each([
  { agent: "claude", label: "opus", model: "opus" },
  { agent: "codex", label: "全体の設定と同じ", model: null },
] as const)(
  "読み直しの失敗後の再選択は、現在のエージェントが $agent のときにだけ対応するモデルで保存する",
  async ({ agent, label, model }) => {
    const app = await setup();
    const earlierRead = deferredResponse();
    const failedRead = deferredResponse();
    const retryRead = deferredResponse();
    app.fetcher.mockReturnValueOnce(earlierRead.promise);
    await act(async () => app.inboxChanged([first.id]));
    app.fetcher.mockReturnValueOnce(failedRead.promise);
    await act(async () => app.inboxChanged([first.id]));
    await act(async () => failedRead.resolve(new Response(null, { status: 503 })));
    await act(async () => earlierRead.resolve(Response.json(first)));

    await app.select("モデル");
    await app.press("Enter");
    await app.press("j");
    app.fetcher.mockImplementationOnce((path, init) => {
      expect([path, init?.method ?? "GET"]).toEqual(["/api/projects/p1", "GET"]);
      return retryRead.promise;
    });
    await app.press("Enter");
    expect(app.writes()).toEqual([]);

    await act(async () => {
      const current = served({ ...first, agent, settingsRevision: 1 });
      app.details.set(first.id, current);
      retryRead.resolve(Response.json(current));
    });
    expect(app.buffer()).toHaveTextContent(`モデル ${label}`);
    expect(app.writes().map(({ body }) => body)).toEqual(
      model === null ? [] : [{ model, expectedAgent: "claude", expectedApiProvider: null }],
    );
  },
);

it("読み直しの失敗後に再選択して 404 を受け取ると、プロジェクトが見つからないことを表示する", async () => {
  const app = await setup();
  app.fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await act(async () => app.inboxChanged([first.id]));
  app.details.delete(first.id);

  await app.choose("モデル", "opus");

  expect(screen.getByText("プロジェクトが見つかりません", { exact: true })).toBeVisible();
  expect(app.writes()).toEqual([]);
});

it("最新の読み直しが保存済みの設定より古い版を返したら、モデルの保存の前提に使わない", async () => {
  const app = await setup([{ ...first, settingsRevision: 2 }]);
  const staleRead = deferredResponse();
  app.fetcher.mockReturnValueOnce(staleRead.promise);
  await act(async () => app.inboxChanged([first.id]));
  await app.choose("モデル", "opus");

  await act(async () => staleRead.resolve(Response.json({ ...first, settingsRevision: 1 })));

  expect(app.buffer()).toHaveTextContent(
    "エージェントを確認できませんでした。モデルを選び直してください。",
  );
  expect(app.buffer()).toHaveTextContent("モデル 全体の設定と同じ");
  expect(app.writes()).toEqual([]);
});

it("先に始まった読み直しの応答でも、サーバーの設定の版が新しければ表示する", async () => {
  const earlierRead = deferredResponse();
  const app = await setup();

  app.fetcher.mockReturnValueOnce(earlierRead.promise);
  await act(async () => app.inboxChanged([first.id]));
  await act(async () => {
    app.details.set(first.id, { ...first, settingsRevision: 1, model: "sonnet" });
    app.inboxChanged([first.id]);
  });
  expect(app.buffer()).toHaveTextContent("モデル sonnet");

  const newest = { ...first, settingsRevision: 2, model: "opus" };
  await act(async () => earlierRead.resolve(Response.json(newest)));
  expect(app.buffer()).toHaveTextContent("モデル opus");
});

it("待っている間に別のエージェントへ切り替わったモデル選択は、元のエージェントに戻っても送らない", async () => {
  const changedRead = deferredResponse();
  const restoredRead = deferredResponse();
  const app = await setup();

  app.fetcher.mockReturnValueOnce(changedRead.promise);
  await act(async () => app.inboxChanged([first.id]));
  await app.choose("モデル", "opus");
  app.fetcher.mockReturnValueOnce(restoredRead.promise);
  await act(async () => app.inboxChanged([first.id]));

  await act(async () =>
    changedRead.resolve(Response.json(served({ ...first, settingsRevision: 1, agent: "codex" }))),
  );
  expect(app.buffer()).toHaveTextContent("モデル 全体の設定と同じ");
  await app.select("エージェント");
  await app.press("Enter");
  expect(screen.getByRole("menu", { name: "エージェントの選択肢" })).toBeVisible();
  await act(async () => restoredRead.resolve(Response.json({ ...first, settingsRevision: 2 })));

  expect(app.buffer()).toHaveTextContent("モデル 全体の設定と同じ");
  expect(app.writes()).toEqual([]);
});

it("別の欄の新しい保存を古い応答で上書きせず、読み直しに失敗しても両方を表示する", async () => {
  const permissionResponse = deferredResponse();
  let failRead = false;
  const app = await setup([first], "/settings", undefined, {
    readProject: async (project) =>
      failRead ? new Response(null, { status: 503 }) : Response.json(project),
    saveSettings: async (saved) =>
      saved.model === null ? permissionResponse.promise : Response.json(saved),
  });

  failRead = true;
  await app.choose("許可の扱い", "毎回確認する (default)");
  const previous = app.details.get(first.id)!;
  await app.choose("モデル", "sonnet");
  await act(async () => permissionResponse.resolve(Response.json(previous)));

  expect(app.buffer()).toHaveTextContent("許可の扱い 毎回確認する (default)");
  expect(app.buffer()).toHaveTextContent("モデル sonnet");
});

it("設定を開き直したあとに同じ欄を保存すると、遅れて届く開き直す前の値を表示しない", async () => {
  const previousResponse = deferredResponse();
  let failRead = false;
  const app = await setup([first], "/settings", undefined, {
    readProject: async (project) =>
      failRead ? new Response(null, { status: 503 }) : Response.json(project),
    saveSettings: async (saved) =>
      saved.permissionMode === "default" ? previousResponse.promise : Response.json(saved),
  });

  failRead = true;
  await app.choose("許可の扱い", "毎回確認する (default)");
  const previous = app.details.get(first.id)!;
  await app.reopen();
  await app.choose("許可の扱い", "編集だけ確認しない (acceptEdits)");
  await act(async () => previousResponse.resolve(Response.json(previous)));

  expect(app.buffer()).toHaveTextContent("許可の扱い 編集だけ確認しない (acceptEdits)");
});

it("Claude Code のモデルの保存応答より先に Codex への変更が届くと、Codex の既定を表示し続ける", async () => {
  const response = deferredResponse();
  const app = await setup([first], "/settings", undefined, {
    saveModel: async (updated) => {
      app.details.set(first.id, updated);
      return response.promise;
    },
  });

  await app.choose("モデル", "sonnet");
  const previous = app.details.get(first.id)!;
  await act(async () => {
    app.details.set(first.id, {
      ...previous,
      settingsRevision: previous.settingsRevision + 1,
      agent: "codex",
      model: null,
    });
    app.inboxChanged([first.id]);
  });
  await app.select("エージェント");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "エージェント" })).toHaveTextContent("Codex"),
  );
  await act(async () => response.resolve(Response.json(previous)));

  expect(app.buffer()).toHaveTextContent("モデル 全体の設定と同じ");
  expect(app.writes().map(({ body }) => body)).toEqual([
    { model: "sonnet", expectedAgent: "claude", expectedApiProvider: null },
  ]);
});

it("Codex への切替応答より先に別画面で選んだモデルが届くと、そのモデルを表示し続ける", async () => {
  const response = deferredResponse();
  const app = await setup([{ ...first, model: "sonnet" }], "/settings", undefined, {
    models: async () =>
      Response.json({
        apiProviders: [],
        models: [{ id: "sol", displayName: "Sol", isDefault: false }],
      }),
    saveAgent: async (updated) => {
      app.details.set(first.id, updated);
      return response.promise;
    },
  });

  await app.choose("エージェント", "Codex");
  const previous = app.details.get(first.id)!;
  await act(async () => {
    app.details.set(first.id, {
      ...previous,
      settingsRevision: previous.settingsRevision + 1,
      model: "sol",
    });
    app.inboxChanged([first.id]);
  });
  await app.select("モデル");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "モデル" })).toHaveTextContent("Sol"),
  );
  await act(async () => response.resolve(Response.json(previous)));

  expect(app.buffer()).toHaveTextContent("モデル Sol");
  expect(app.writes().map(({ body }) => body)).toEqual([
    {
      agent: "codex",
      expectedAgent: "claude",
      expectedApiProvider: null,
    },
  ]);
});

it("別画面で保存前のモデルに戻した場合も、古い保存応答で表示を書き換えない", async () => {
  const response = deferredResponse();
  let failRead = false;
  const project = { ...first, model: "opus" };
  const app = await setup([project], "/settings", undefined, {
    readProject: async (project) =>
      failRead ? new Response(null, { status: 503 }) : Response.json(project),
    saveModel: async (updated) => {
      app.details.set(first.id, updated);
      return response.promise;
    },
  });

  await app.choose("モデル", "sonnet");
  expect(app.buffer()).toHaveTextContent("モデル sonnet");
  const previous = app.details.get(first.id)!;
  await act(async () => {
    app.details.set(first.id, { ...project, settingsRevision: previous.settingsRevision + 1 });
    app.inboxChanged([first.id]);
  });
  failRead = true;
  await act(async () => response.resolve(Response.json(previous)));

  expect(app.buffer()).toHaveTextContent("モデル opus");
});

it("配信による設定の読み直しが保存後の読み直しより遅れても、Codex の新しいモデルを表示する", async () => {
  const response = deferredResponse();
  const notificationRead = deferredResponse();
  const app = await setup([{ ...first, model: "sonnet" }], "/settings", undefined, {
    models: async () =>
      Response.json({
        apiProviders: [],
        models: [{ id: "sol", displayName: "Sol", isDefault: false }],
      }),
    saveAgent: async (updated) => {
      app.details.set(first.id, updated);
      return response.promise;
    },
  });

  await app.choose("エージェント", "Codex");
  const previous = app.details.get(first.id)!;
  app.fetcher.mockImplementationOnce((path) => {
    expect(path).toBe("/api/projects/p1");
    return notificationRead.promise;
  });
  await act(async () => {
    app.details.set(first.id, {
      ...previous,
      settingsRevision: previous.settingsRevision + 1,
      model: "sol",
    });
    app.inboxChanged([first.id]);
  });
  await act(async () => response.resolve(Response.json(previous)));
  await act(async () => notificationRead.resolve(Response.json(previous)));

  expect(app.buffer()).toHaveTextContent("モデル Sol");
});

it("モデルの送信前にエージェントが切り替わると、同じ ID が候補にあっても以前の変更を送らない", async () => {
  const app = await setup([first], "/settings", undefined, {
    models: async () =>
      Response.json({
        apiProviders: [],
        models: [{ id: "opus", displayName: "Opus", isDefault: false }],
      }),
  });
  await app.select("モデル");
  vi.useFakeTimers();
  try {
    await app.press("<C-a>");
    expect(app.buffer()).toHaveTextContent("モデル opus");

    await act(async () => {
      app.details.set(first.id, { ...first, agent: "codex" });
      app.inboxChanged([first.id]);
    });
    await app.press("j");

    expect(app.buffer()).toHaveTextContent("モデル 全体の設定と同じ");
    expect(app.writes()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it("モデル一覧を開いている間にエージェントが切り替わると、以前の選択を閉じて新しい値を保つ", async () => {
  const app = await setup([first], "/settings", undefined, {
    models: async () =>
      Response.json({
        apiProviders: [],
        models: [{ id: "sol", displayName: "Sol", isDefault: false }],
      }),
  });

  await app.select("モデル");
  await app.press("Enter");
  expect(screen.getByRole("menu", { name: "モデルの選択肢" })).toBeVisible();
  await act(async () => {
    app.details.set(first.id, { ...first, agent: "codex", model: "sol" });
    app.inboxChanged([first.id]);
  });

  expect(screen.queryByRole("menu")).toBeNull();
  expect(app.buffer()).toHaveTextContent("モデル Sol");
  expect(app.writes()).toEqual([]);
});

it("同じエージェントの設定を読み直しても、連続で変更したモデルをまとめて保存する", async () => {
  const app = await setup();
  await app.select("モデル");
  vi.useFakeTimers();
  try {
    await app.press("<C-a>");
    await app.press("<C-a>");
    await act(async () => {
      app.details.set(first.id, { ...first, permissionMode: "default" });
      app.inboxChanged([first.id]);
    });

    expect(app.buffer()).toHaveTextContent("モデル sonnet");
    expect(app.buffer()).toHaveTextContent("許可の扱い 毎回確認する (default)");
    expect(app.writes()).toEqual([]);
    await act(async () => vi.advanceTimersByTimeAsync(500));

    expect(app.writes().map(({ body }) => body)).toEqual([
      { model: "sonnet", expectedAgent: "claude", expectedApiProvider: null },
    ]);
  } finally {
    vi.useRealTimers();
  }
});

it.each([true, false])(
  "エージェントの保存待ちはモデルの変更を止め、応答後に操作を再開する (成功=%s)",
  async (success) => {
    let finish!: () => void;
    const app = await setup([{ ...first, model: "sonnet" }], "/settings", undefined, {
      models: async () =>
        Response.json({
          apiProviders: [],
          models: [{ id: "sol", displayName: "Sol", isDefault: false }],
        }),
      saveAgent: async (updated) =>
        new Promise((resolve) => {
          finish = () => {
            const current = app.details.get(first.id)!;
            if (success) {
              app.details.set(first.id, {
                ...current,
                agent: updated.agent,
                model: updated.model,
              });
              resolve(Response.json(updated));
            } else {
              resolve(Response.json({ error: { message: "保存できません" } }, { status: 400 }));
            }
          };
        }),
    });
    await app.choose("エージェント", "Codex");
    await app.select("モデル");
    await app.press("<CR>");
    expect(screen.queryByRole("menu")).toBeNull();
    await app.press("<C-a>");
    expect(app.buffer()).toHaveTextContent("モデル sonnet");
    await app.press("<C-x>");
    expect(app.buffer()).toHaveTextContent("モデル sonnet");
    await app.choose("許可の扱い", "毎回確認する (default)");
    expect(app.writes().map(({ body }) => body)).toEqual([
      {
        agent: "codex",
        expectedAgent: "claude",
        expectedApiProvider: null,
      },
      { permissionMode: "default" },
    ]);

    await act(async () => finish());
    if (success) {
      await app.select("モデル");
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "モデル" })).toHaveTextContent(
          "全体の設定と同じ",
        ),
      );
      await app.choose("モデル", "Sol");
      expect(app.buffer()).toHaveTextContent("毎回確認する (default)");
      expect(app.writes().at(-1)?.body).toEqual({
        model: "sol",
        expectedAgent: "codex",
        expectedApiProvider: null,
      });
    } else {
      await app.select("モデル");
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "モデル" })).toHaveTextContent("sonnet"),
      );
      await app.choose("モデル", "haiku");
      expect(app.writes().at(-1)?.body).toEqual({
        model: "haiku",
        expectedAgent: "claude",
        expectedApiProvider: null,
      });
    }
  },
);

it.each(["エージェント保存", "モデル保存", "モデル競合"] as const)(
  "%s の PATCH が返ったら、再取得が終わる前でも設定欄を編集できる",
  async (operation) => {
    const response = deferredResponse();
    const refresh = deferredResponse();
    const message = "エージェントが変更されました。モデルを選び直してください。";
    let holdRead = false;
    let saved: ProjectSettings | undefined;
    const deferSave = (updated: ProjectSettings) => {
      if (saved) {
        app.details.set(first.id, updated);
        return Promise.resolve(Response.json(updated));
      }
      saved = updated;
      return response.promise;
    };
    const app = await setup([first], "/settings", undefined, {
      saveAgent: deferSave,
      saveModel: deferSave,
      models: async () =>
        Response.json({
          apiProviders: [],
          models: [{ id: "sol", displayName: "Sol", isDefault: false }],
        }),
      readProject: (project) =>
        holdRead ? refresh.promise : Promise.resolve(Response.json(project)),
    });

    if (operation === "エージェント保存") await app.choose("エージェント", "Codex");
    else await app.choose("モデル", "opus");
    await app.select("エージェント");
    await app.press("Enter");
    expect(screen.queryByRole("menu")).toBeNull();
    holdRead = true;
    app.fetcher.mockClear();
    await act(async () => {
      if (operation === "モデル競合")
        response.resolve(Response.json({ error: { message } }, { status: 409 }));
      else {
        app.details.set(first.id, saved!);
        response.resolve(Response.json(saved));
      }
    });
    expect(app.fetcher).toHaveBeenCalledWith("/api/projects/p1", undefined);
    if (operation === "モデル競合") expect(app.notify).toHaveBeenCalledWith(message, "error");
    else if (operation === "モデル保存") expect(app.buffer()).toHaveTextContent("モデル opus");
    else expect(app.buffer()).toHaveTextContent("モデル 全体の設定と同じ");

    await app.press("Enter");
    expect(screen.getByRole("menu", { name: "エージェントの選択肢" })).toBeVisible();
    await app.press("Escape");
    const next =
      operation === "エージェント保存"
        ? { label: "Sol", model: "sol", agent: "codex" }
        : { label: "haiku", model: "haiku", agent: "claude" };
    await app.choose("モデル", next.label);
    if (operation === "モデル競合") {
      expect(app.writes()).toEqual([]);
      await act(async () => refresh.resolve(Response.json(app.details.get(first.id))));
    }
    expect(app.writes().map(({ body }) => body)).toEqual([
      { model: next.model, expectedAgent: next.agent, expectedApiProvider: null },
    ]);
  },
);

it("モデルの保存待ちに設定を開き直しても、応答までは同じプロジェクトのエージェントの変更を止める", async () => {
  let finish!: () => void;
  const app = await setup([first, second], "/settings", undefined, {
    saveModel: async (updated) =>
      new Promise((resolve) => {
        finish = () => {
          app.details.set(first.id, updated);
          resolve(Response.json(updated));
        };
      }),
  });
  await app.choose("モデル", "sonnet");
  await app.reopen();
  await app.select("エージェント");
  await app.press("<CR>");
  expect(screen.queryByRole("menu")).toBeNull();
  await app.press("<C-a>");
  expect(app.buffer()).toHaveTextContent("エージェント Claude Code");

  app.details.delete(first.id);
  app.details.set(first.id, first);
  await act(async () => app.refreshProjects());
  expect(await screen.findByRole("tab", { name: "web", selected: true })).toBeVisible();
  await app.choose("エージェント", "Codex");
  expect(app.writes().map(({ path, body }) => [path, body])).toEqual([
    ["/api/projects/p1", { model: "sonnet", expectedAgent: "claude", expectedApiProvider: null }],
    [
      "/api/projects/p2",
      {
        agent: "codex",
        expectedAgent: "claude",
        expectedApiProvider: null,
      },
    ],
  ]);

  await act(async () => finish());
  app.details.delete(second.id);
  app.details.set(second.id, second);
  await act(async () => app.refreshProjects());
  await app.select("モデル");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "モデル" })).toHaveTextContent("sonnet"),
  );
  await app.choose("エージェント", "Codex");
  expect(app.writes().at(-1)).toEqual({
    path: "/api/projects/p1",
    method: "PATCH",
    body: {
      agent: "codex",
      expectedAgent: "claude",
      expectedApiProvider: null,
    },
  });
});

it("表示先を移った後にエージェントの確認に失敗しても、保留したモデルを送らず再取得しない", async () => {
  let active = true;
  const app = await setup([first], "/settings", undefined, { active: () => active });
  const read = deferredResponse();
  app.fetcher.mockReturnValueOnce(read.promise);
  await act(async () => app.inboxChanged([first.id]));
  await app.select("モデル");
  await app.press("Enter");
  await act(async () => fireEvent.click(screen.getByRole("menuitemradio", { name: "opus" })));
  const count = app.fetcher.mock.calls.length;
  active = false;
  await act(async () => read.resolve(new Response(null, { status: 503 })));
  expect([app.writes(), app.fetcher.mock.calls.length]).toEqual([[], count]);
});

it("「すべて」の表示中は設定のワークスペースに今の所属先を出し、移しても表示先を変えずに同じ設定を開く", async () => {
  const app = await setup([first], "/settings?project=p1", undefined, { selection: "all" });
  await app.select("ワークスペース");
  await app.press("Enter");
  expect(
    screen.getAllByRole("menuitemradio").map((item) => [item.textContent, item.ariaChecked]),
  ).toEqual([
    ["仕事", "true"],
    ["個人開発", "false"],
  ]);
  await act(async () => fireEvent.click(screen.getByRole("menuitemradio", { name: "個人開発" })));
  expect([
    app.writes(),
    app.workspaces.snapshot().selected?.id,
    app.navigate.mock.calls.at(-1),
  ]).toEqual([
    [
      {
        path: "/api/projects/p1",
        method: "PATCH",
        body: {
          workspaceId: "00000000000000000000000001",
          expectedWorkspaceId: "01J0000000000000000000000W",
        },
      },
    ],
    "all",
    ["/settings?project=p1"],
  ]);
});

it("「すべて」の表示中に設定で所属を移せなかったら、表示先を変えずに理由を知らせる", async () => {
  const app = await setup([first], "/settings?project=p1", "所属を変更できませんでした。", {
    selection: "all",
  });
  await app.choose("ワークスペース", "個人開発");
  expect([app.notify.mock.calls.at(-1), app.workspaces.snapshot().selected?.id]).toEqual([
    ["所属を変更できませんでした。", "error"],
    "all",
  ]);
});

it("所属の Ctrl+a の確定前に他の画面へ移ったら保存後もその画面に残る", async () => {
  const app = await setup();
  await app.select("ワークスペース");
  await app.press("<C-a>");
  await act(async () => app.workspaces.navigate("/help", app.navigate));
  await app.press("j");
  expect(app.writes()).toEqual([
    {
      path: "/api/projects/p1",
      method: "PATCH",
      body: {
        workspaceId: "00000000000000000000000001",
        expectedWorkspaceId: "01J0000000000000000000000W",
      },
    },
  ]);
  expect(app.navigate.mock.calls.at(-1)).toEqual(["/help"]);
});

it("設定の検索で一致する欄へ移り、編集と検索の取り消しは元の操作先に戻る", async () => {
  const app = await setup([first], "/settings?project=p1");
  const original = await screen.findByRole("button", { name: "エージェント" });
  expect(original).toHaveFocus();
  fireEvent.keyDown(original, { key: "/" });
  const search = screen.getByRole("textbox", { name: "設定を検索" });
  expect(search).toHaveFocus();
  fireEvent.change(search, { target: { value: "名前" } });
  fireEvent.keyDown(search, { key: "Enter" });
  const edit = screen.getByRole("button", { name: "名前" });
  expect(edit).toHaveFocus();
  fireEvent.keyDown(edit, { key: "Enter" });
  const input = screen.getByRole("textbox", { name: "名前" });
  for (const key of ["j", "k", "/", " "]) expect(fireEvent.keyDown(input, { key })).toBe(true);
  fireEvent.change(input, { target: { value: "変更中" } });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect(input).toHaveFocus();
  expect(app.writes()).toEqual([]);
  fireEvent.keyDown(input, { key: "Escape" });
  expect(search).toHaveValue("名前");
  fireEvent.keyDown(screen.getByRole("button", { name: "名前" }), { key: "Escape" });
  expect(search).toHaveValue("");
  expect(screen.getByRole("button", { name: "エージェント" })).toHaveFocus();
});

it("別タブの検索結果で選択肢を増やして Esc を押すと、元のタブへ戻る前に保存する", async () => {
  const app = await setup();
  await app.press("h");
  await app.press("/");
  fireEvent.change(screen.getByRole("textbox", { name: "設定を検索" }), {
    target: { value: "許可の扱い" },
  });
  await app.press("Enter");
  await app.press("<C-a>");
  await app.press("Escape");
  expect(screen.getByRole("button", { name: "リポジトリ" })).toHaveFocus();
  expect(app.writes()).toEqual([
    { method: "PATCH", path: "/api/projects/p1", body: { permissionMode: "acceptEdits" } },
  ]);
});

it("現在のエージェントを選び直すと保存済みモデルを保ってメニューを閉じる", async () => {
  const app = await setup([{ ...first, model: "sonnet" }]);
  await app.select("エージェント");
  await app.press("Enter");
  await app.press("Enter");
  expect(screen.getByRole("button", { name: "エージェント" })).toHaveFocus();
  expect(screen.getByRole("button", { name: "モデル" }).textContent).toBe("sonnet⌄");
  expect(app.writes()).toEqual([]);
});

it("タブ移動後も送信中の名前の編集を止め、非表示での失敗を一度知らせて入力を残す", async () => {
  const response = deferredResponse();
  const app = await setup([first], "/settings?project=p1", undefined, {
    saveSettings: () => response.promise,
  });
  await app.select("名前");
  await app.press("Enter");
  await app.writeField("名前", "saved-name");
  const globalTab = screen.getByRole("tab", { name: "全体" });
  const projectTab = screen.getByRole("tab", { name: "shop-api" });
  fireEvent.click(globalTab);
  fireEvent.click(projectTab);
  const name = () => screen.getByRole("textbox", { name: "名前" });
  expect(name()).toHaveValue("saved-name");
  expect(name()).toHaveAttribute("readonly");
  fireEvent.click(globalTab);
  const repository = screen.getByRole("button", { name: "リポジトリ" });
  expect(repository).toHaveFocus();
  await act(async () =>
    response.resolve(
      Response.json({ error: { message: "保存できませんでした" } }, { status: 400 }),
    ),
  );
  expect(repository).toHaveFocus();
  expect(app.notify.mock.calls).toEqual([["保存できませんでした", "error"]]);
  fireEvent.click(projectTab);
  expect(name()).toHaveValue("saved-name");
  expect(name()).toHaveAttribute("aria-invalid", "true");
  expect(name()).not.toHaveAttribute("readonly");
});

it("プロジェクト指定なしで先頭の読み込みに失敗しても全体を操作でき、再読み込みで同じプロジェクトを開く", async () => {
  const readProject = vi.fn(async (project: ProjectSettings) => Response.json(project));
  readProject.mockResolvedValueOnce(
    Response.json({ error: { message: "設定取得失敗" } }, { status: 503 }),
  );
  const app = await setup([first, second], "/settings", undefined, { readProject });
  expect(screen.getByRole("alert").textContent).toBe("設定取得失敗");
  expect(screen.getByRole("button", { name: "一覧へ戻る" })).toBeVisible();
  await app.press("h");
  expect(screen.getByRole("button", { name: "リポジトリ" })).toHaveFocus();
  await app.press("l");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "再読み込み" })));
  expect(screen.getByRole("tab", { name: "shop-api", selected: true })).toBeVisible();
  expect(screen.getByRole("button", { name: "エージェント" })).toBeVisible();
});

it("登録順で2番目のプロジェクトは、欄を検索してもツリーと同じ紫の印を保つ", async () => {
  const app = await setup([first, second], "/settings?project=p2");
  await app.press("/");
  const input = screen.getByRole("textbox", { name: "設定を検索" });
  fireEvent.change(input, { target: { value: "名前" } });
  expect(screen.getByRole("button", { name: "名前" })).toBeVisible();
  expect(screen.getByRole("tab", { name: "web" }).querySelector("span")).toHaveStyle({
    backgroundColor: "#7c3aed",
  });
});

it("名前の保存中でも全体の更新を選べて、遅い応答はリポジトリの編集を終わらせない", async () => {
  const response = deferredResponse();
  const app = await setup([first], "/settings?project=p1", undefined, {
    saveSettings: () => response.promise,
  });
  app.load.mockResolvedValue({
    ...settingsSeed,
    harness: { repository: "test/repo", status: "preparing", current: null, error: null },
  });
  await act(async () => app.store.refresh());
  await app.select("名前");
  await app.press("Enter");
  await app.writeField("名前", "testing");
  fireEvent.click(screen.getByRole("tab", { name: "全体" }));
  await app.press("j");
  const refresh = screen.getByRole("button", { name: "ハーネスを更新する" });
  expect(refresh).toHaveFocus();
  await app.press("k");
  await app.press("Enter");
  const field = screen.getByRole("textbox", { name: "リポジトリ" });
  fireEvent.change(field, { target: { value: "other/repo" } });
  await act(async () =>
    response.resolve(Response.json({ ...first, name: "testing", settingsRevision: 1 })),
  );
  expect(field).toHaveFocus();
  expect(field).toHaveValue("other/repo");
  expect(refresh).toBeDisabled();
});

it("Claude Code の API プロバイダーで使えない Ollama Cloud は選べず、デフォルトを選ぶと保存する", async () => {
  const app = await setup(
    [
      {
        ...first,
        agent: "claude",
        apiProvider: "ollama-cloud",
        model: "deepseek-v4.1-flash:1214",
        modelApiProvider: "ollama-cloud",
      },
    ],
    "/settings",
    undefined,
    {
      models: async (agent, apiProvider) =>
        agent === "claude" && apiProvider === "ollama-cloud"
          ? Response.json({
              models: [
                {
                  id: "deepseek-v4.1-flash:1214",
                  displayName: "deepseek-v4.1-flash:1214 (既定)",
                  isDefault: true,
                  apiProvider: "ollama-cloud",
                },
              ],
              apiProviders: [
                { id: "default", available: true },
                { id: "ollama-cloud", available: false },
              ],
            })
          : Response.json({
              models: [],
              apiProviders: [
                { id: "default", available: true },
                { id: "ollama-cloud", available: false },
              ],
            }),
    },
  );
  await app.select("API プロバイダー");
  await app.press("Enter");
  expect(
    await screen.findByText(/Ollama Cloud を使うには、ランナーに OLLAMA_API_KEY/),
  ).toBeVisible();
  expect(await screen.findByRole("menuitemradio", { name: "Ollama Cloud" })).toBeDisabled();
  await app.press("j");
  await app.press("Enter");
  await waitFor(() =>
    expect(app.writes().map((w) => w.body)).toEqual([
      expect.objectContaining({ apiProvider: "default" }),
    ]),
  );
});

it("Ollama Cloud の既定が一覧に無いとき、Esc で元の接続先に戻し、使えるモデルが 0 件なら開き直す案内を出す", async () => {
  let models: {
    id: string;
    displayName: string;
    isDefault: boolean;
    apiProvider: "ollama-cloud";
  }[] = [
    {
      id: "qwen3:cloud",
      displayName: "qwen3:cloud",
      isDefault: false,
      apiProvider: "ollama-cloud",
    },
  ];
  const app = await setup([first], "/settings", undefined, {
    models: async (agent, apiProvider) =>
      Response.json({
        models: agent === "claude" && apiProvider === "ollama-cloud" ? models : [],
        apiProviders: [
          { id: "default", available: true },
          { id: "ollama-cloud", available: true },
        ],
      }),
  });
  await app.select("API プロバイダー");
  await app.press("Enter");
  const menu = screen.getByRole("menu", { name: "API プロバイダーの選択肢" });
  await act(async () =>
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "Ollama Cloud" })),
  );
  expect(
    await screen.findByText("既定のモデルを利用できません。別のモデルを選んでください。"),
  ).toBeVisible();
  expect(app.writes()).toEqual([]);
  await app.press("Escape");
  await waitFor(() =>
    expect(
      screen.queryByText("既定のモデルを利用できません。別のモデルを選んでください。"),
    ).toBeNull(),
  );
  expect(app.writes()).toEqual([]);

  models = [];
  await app.select("API プロバイダー");
  await app.press("Enter");
  const again = screen.getByRole("menu", { name: "API プロバイダーの選択肢" });
  await act(async () =>
    fireEvent.click(within(again).getByRole("menuitemradio", { name: "Ollama Cloud" })),
  );
  expect(
    await screen.findByText("Ollama Cloud で使えるモデルがありません。設定を開き直してください。"),
  ).toBeVisible();
  expect(app.writes()).toEqual([]);
});

it("モデルの一覧を読み込めないときは既定と保存済みの候補を残し、開き直すと取り直す", async () => {
  let fail = true;
  const app = await setup(
    [
      {
        ...first,
        agent: "claude",
        apiProvider: "ollama-cloud",
        model: "deepseek-v4.1-flash:1214",
        modelApiProvider: "ollama-cloud",
      },
    ],
    "/settings?project=p1",
    undefined,
    {
      models: async (agent, apiProvider) =>
        agent === "claude" && apiProvider === "ollama-cloud" && fail
          ? Response.json({ error: { code: "models_failed", message: "失敗" } }, { status: 502 })
          : Response.json({
              models: [
                {
                  id: "deepseek-v4.1-flash:1214",
                  displayName: "deepseek-v4.1-flash:1214 (既定)",
                  isDefault: true,
                  apiProvider: "ollama-cloud",
                },
                {
                  id: "qwen3:cloud",
                  displayName: "qwen3:cloud",
                  isDefault: false,
                  apiProvider: "ollama-cloud",
                },
              ],
              apiProviders: [
                { id: "default", available: true },
                { id: "ollama-cloud", available: true },
              ],
            }),
    },
  );
  await app.select("モデル");
  await app.press("Enter");
  const menu = screen.getByRole("menu", { name: "モデルの選択肢" });
  await waitFor(() =>
    expect(
      within(menu)
        .getAllByRole("menuitemradio")
        .map((item) => item.textContent),
    ).toEqual(
      ["全体の設定と同じ (deepseek-v4.1-flash:1214)", "deepseek-v4.1-flash:1214 (既定)"][0] === ""
        ? []
        : ["全体の設定と同じ (deepseek-v4.1-flash:1214)", "deepseek-v4.1-flash:1214 (既定)"],
    ),
  );
  expect(screen.getByText(/モデルの一覧を読めませんでした/)).toBeVisible();
  await app.press("Escape");
  fail = false;
  await app.select("モデル");
  await app.press("Enter");
  await waitFor(() =>
    expect(screen.getAllByRole("menuitemradio").map((item) => item.textContent)).toContain(
      "qwen3:cloud",
    ),
  );
});

it("設定の全体でエージェントを選ぶと、Claude Code のデフォルトに戻して保存する", async () => {
  const app = await setup([first], "/settings?project=p1");
  await act(async () => fireEvent.click(screen.getByRole("tab", { name: "全体" })));
  await app.select("エージェント");
  await app.press("Enter");
  const menu = screen.getByRole("menu", { name: "エージェントの選択肢" });
  expect(
    within(menu)
      .getAllByRole("menuitemradio")
      .map((item) => item.textContent),
  ).toEqual(["Claude Code", "Codex"]);
  await act(async () =>
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "Codex" })),
  );
  await waitFor(() =>
    expect(app.writes()).toEqual([
      {
        path: "/api/settings/agent",
        method: "PUT",
        body: { agent: "codex", apiProvider: null, model: null },
      },
    ]),
  );
  expect(app.buffer()).toHaveTextContent("エージェント Codex");
  expect(app.buffer()).toHaveTextContent("API プロバイダー OpenAI");
  expect(app.buffer()).toHaveTextContent("モデル Codex の既定");
});

it("設定の全体で Ollama Cloud を選ぶと既定のモデルを入れ、既定が一覧に無ければ別モデルを選んでから保存する", async () => {
  const app = await setup([first], "/settings?project=p1", undefined, {
    models: async (agent, apiProvider) =>
      agent === "claude" && apiProvider === "ollama-cloud"
        ? Response.json({
            models: [
              {
                id: "qwen3:cloud",
                displayName: "qwen3:cloud",
                isDefault: false,
                apiProvider: "ollama-cloud",
              },
            ],
            apiProviders: [
              { id: "default", available: true },
              { id: "ollama-cloud", available: true },
            ],
          })
        : Response.json({
            models: [],
            apiProviders: [
              { id: "default", available: true },
              { id: "ollama-cloud", available: true },
            ],
          }),
  });
  await act(async () => fireEvent.click(screen.getByRole("tab", { name: "全体" })));
  await app.select("API プロバイダー");
  await app.press("Enter");
  const providers = screen.getByRole("menu", { name: "API プロバイダーの選択肢" });
  await act(async () =>
    fireEvent.click(within(providers).getByRole("menuitemradio", { name: "Ollama Cloud" })),
  );
  expect(
    await screen.findByText("既定のモデルを利用できません。別のモデルを選んでください。"),
  ).toBeVisible();
  expect(app.writes()).toEqual([]);
  const models = await screen.findByRole("menu", { name: "モデルの選択肢" });
  await act(async () =>
    fireEvent.click(within(models).getByRole("menuitemradio", { name: "qwen3:cloud" })),
  );
  await waitFor(() =>
    expect(app.writes().at(-1)).toEqual({
      path: "/api/settings/agent",
      method: "PUT",
      body: { agent: "claude", apiProvider: "ollama-cloud", model: "qwen3:cloud" },
    }),
  );
});

it("「すべてのプロジェクトで全体の設定を使う」を押すと確認が出て、確定すると登録中のプロジェクトを全体の設定と同じにする", async () => {
  const app = await setup([first, second], "/settings?project=p1");
  await act(async () => fireEvent.click(screen.getByRole("tab", { name: "全体" })));
  await app.select("すべてのプロジェクトで全体の設定を使う");
  await app.press("Enter");
  const confirmation = await screen.findByLabelText("操作の確認");
  expect(confirmation).toHaveTextContent(
    "2 件のプロジェクトのエージェント・API プロバイダー・モデルを、全体の設定と同じにしますか?",
  );
  await act(async () => app.controller.answer(new KeyboardEvent("keydown", { key: "n" })));
  expect(app.writes()).toEqual([]);
  await app.press("Enter");
  await screen.findByLabelText("操作の確認");
  await act(async () => app.controller.answer(new KeyboardEvent("keydown", { key: "y" })));
  await waitFor(() =>
    expect(app.rawWrites()).toEqual([
      {
        path: "/api/projects/p1",
        method: "PATCH",
        body: {
          agent: null,
          expectedAgent: "claude",
          expectedApiProvider: null,
          expectedResolvedAgent: "claude",
          expectedResolvedApiProvider: "default",
        },
      },
      {
        path: "/api/projects/p2",
        method: "PATCH",
        body: {
          agent: null,
          expectedAgent: "claude",
          expectedApiProvider: null,
          expectedResolvedAgent: "claude",
          expectedResolvedApiProvider: "default",
        },
      },
    ]),
  );
});

it("登録中のプロジェクトがないときは「すべてのプロジェクトで全体の設定を使う」を押せない", async () => {
  await setup([], "/settings");
  await act(async () => fireEvent.click(screen.getByRole("tab", { name: "全体" })));
  expect(
    screen.getByRole("button", { name: "すべてのプロジェクトで全体の設定を使う" }),
  ).toBeDisabled();
});

it("プロジェクトで既定のモデルが無い Ollama Cloud を選ぶと Ollama Cloud の候補を開き、選んだモデルと接続先をまとめて保存する", async () => {
  const app = await setup([first], "/settings?project=p1", undefined, {
    models: async (agent, apiProvider) =>
      Response.json({
        models:
          agent === "claude" && apiProvider === "ollama-cloud"
            ? [
                {
                  id: "qwen3:cloud",
                  displayName: "qwen3:cloud",
                  isDefault: false,
                  apiProvider: "ollama-cloud",
                },
              ]
            : [],
        apiProviders: [
          { id: "default", available: true },
          { id: "ollama-cloud", available: true },
        ],
      }),
  });
  await app.select("API プロバイダー");
  await app.press("Enter");
  const providers = screen.getByRole("menu", { name: "API プロバイダーの選択肢" });
  await act(async () =>
    fireEvent.click(within(providers).getByRole("menuitemradio", { name: "Ollama Cloud" })),
  );
  expect(
    await screen.findByText("既定のモデルを利用できません。別のモデルを選んでください。"),
  ).toBeVisible();
  expect(app.writes()).toEqual([]);
  const models = screen.getByRole("menu", { name: "モデルの選択肢" });
  expect(
    within(models)
      .getAllByRole("menuitemradio")
      .map((item) => item.textContent),
  ).toEqual(["qwen3:cloud"]);
  await act(async () =>
    fireEvent.click(within(models).getByRole("menuitemradio", { name: "qwen3:cloud" })),
  );
  await waitFor(() =>
    expect(app.writes()).toEqual([
      {
        path: "/api/projects/p1",
        method: "PATCH",
        body: {
          apiProvider: "ollama-cloud",
          model: "qwen3:cloud",
          expectedAgent: "claude",
          expectedApiProvider: null,
        },
      },
    ]),
  );
});

it("設定の全体を開くと Ollama Cloud の利用可否を取得し、欄を開く前の Ctrl+a でも Ollama Cloud を選べる", async () => {
  const app = await setup([first], "/settings?project=p1", undefined, {
    models: async (agent, apiProvider) =>
      Response.json({
        models:
          agent === "claude" && apiProvider === "ollama-cloud"
            ? [
                {
                  id: "deepseek-v4.1-flash:1214",
                  displayName: "deepseek-v4.1-flash:1214 (既定)",
                  isDefault: true,
                  apiProvider: "ollama-cloud",
                },
              ]
            : [],
        apiProviders: [
          { id: "default", available: true },
          { id: "ollama-cloud", available: true },
        ],
      }),
  });
  await act(async () => fireEvent.click(screen.getByRole("tab", { name: "全体" })));
  await waitFor(() =>
    expect(
      app.fetcher.mock.calls.some(
        ([path, init]) => path === "/api/agents/claude/models" && (init?.method ?? "GET") === "GET",
      ),
    ).toBe(true),
  );
  await waitFor(() => expect(screen.queryByText("接続先の利用可否を確認しています…")).toBeNull());
  await app.select("API プロバイダー");
  vi.useFakeTimers();
  try {
    await app.press("<C-a>");
    expect(app.buffer()).toHaveTextContent("API プロバイダー Ollama Cloud");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(app.writes()).toEqual([
      {
        path: "/api/settings/agent",
        method: "PUT",
        body: {
          agent: "claude",
          apiProvider: "ollama-cloud",
          model: "deepseek-v4.1-flash:1214",
        },
      },
    ]);
  } finally {
    vi.useRealTimers();
  }
});

it("全体で Ollama Cloud の一覧に既定が無いとき、別の接続先で保存したモデルを候補に出さない", async () => {
  const app = await setup([first], "/settings?project=p1", undefined, {
    defaultAgent: { agent: "claude", apiProvider: "default", model: "sonnet" },
    models: async (agent, apiProvider) =>
      Response.json({
        models:
          agent === "claude" && apiProvider === "ollama-cloud"
            ? [
                {
                  id: "qwen3:cloud",
                  displayName: "qwen3:cloud",
                  isDefault: false,
                  apiProvider: "ollama-cloud",
                },
              ]
            : [],
        apiProviders: [
          { id: "default", available: true },
          { id: "ollama-cloud", available: true },
        ],
      }),
  });
  await act(async () => fireEvent.click(screen.getByRole("tab", { name: "全体" })));
  await waitFor(() => expect(screen.queryByText("接続先の利用可否を確認しています…")).toBeNull());
  await app.select("API プロバイダー");
  await app.press("Enter");
  const providers = screen.getByRole("menu", { name: "API プロバイダーの選択肢" });
  await act(async () =>
    fireEvent.click(within(providers).getByRole("menuitemradio", { name: "Ollama Cloud" })),
  );
  await screen.findByText("既定のモデルを利用できません。別のモデルを選んでください。");
  const models = await screen.findByRole("menu", { name: "モデルの選択肢" });
  expect(
    within(models)
      .getAllByRole("menuitemradio")
      .map((item) => item.textContent),
  ).toEqual(["qwen3:cloud"]);
});

it("全体タブの 3 項目は保存を待つ間は変更できず、失敗すると解除される", async () => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  let calls = 0;
  const app = await setup([first], "/settings?project=p1", undefined, {
    saveDefaultAgent: (body) => {
      calls++;
      return calls === 1 ? pending : Response.json(body);
    },
  });
  await act(async () => fireEvent.click(screen.getByRole("tab", { name: "全体" })));
  await app.select("エージェント");
  await app.press("Enter");
  await act(async () => fireEvent.click(screen.getByRole("menuitemradio", { name: "Codex" })));
  await waitFor(() => expect(calls).toBe(1));
  expect(screen.getByRole("button", { name: "モデル" })).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByRole("button", { name: "API プロバイダー" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await app.select("モデル");
  await app.press("Enter");
  expect(screen.queryByRole("menu", { name: "モデルの選択肢" })).toBeNull();
  await act(async () =>
    finish(
      Response.json(
        { error: { message: "全体の AI の設定を保存できませんでした。" } },
        { status: 400 },
      ),
    ),
  );
  await waitFor(() =>
    expect(app.notify).toHaveBeenCalledWith("全体の AI の設定を保存できませんでした。", "error"),
  );
  expect(screen.getByRole("button", { name: "モデル" })).toHaveAttribute("aria-disabled", "false");
});

it("全体タブで保存済みのエージェントや接続先を選び直しても、接続先とモデルを既定に戻さない", async () => {
  const app = await setup([first], "/settings?project=p1", undefined, {
    defaultAgent: { agent: "claude", apiProvider: "ollama-cloud", model: "qwen3:cloud" },
    models: async (agent, apiProvider) =>
      Response.json({
        models:
          agent === "claude" && apiProvider === "ollama-cloud"
            ? [
                {
                  id: "deepseek-v4.1-flash:1214",
                  displayName: "deepseek-v4.1-flash:1214 (既定)",
                  isDefault: true,
                  apiProvider: "ollama-cloud",
                },
                {
                  id: "qwen3:cloud",
                  displayName: "qwen3:cloud",
                  isDefault: false,
                  apiProvider: "ollama-cloud",
                },
              ]
            : [],
        apiProviders: [
          { id: "default", available: true },
          { id: "ollama-cloud", available: true },
        ],
      }),
  });
  await act(async () => fireEvent.click(screen.getByRole("tab", { name: "全体" })));
  await waitFor(() => expect(screen.queryByText("接続先の利用可否を確認しています…")).toBeNull());
  await app.select("エージェント");
  await app.press("Enter");
  const agentMenu = screen.getByRole("menu", { name: "エージェントの選択肢" });
  await act(async () =>
    fireEvent.click(within(agentMenu).getByRole("menuitemradio", { name: "Claude Code" })),
  );
  await app.select("API プロバイダー");
  await app.press("Enter");
  const providerMenu = screen.getByRole("menu", { name: "API プロバイダーの選択肢" });
  await act(async () =>
    fireEvent.click(within(providerMenu).getByRole("menuitemradio", { name: "Ollama Cloud" })),
  );
  expect(app.writes()).toEqual([]);
  expect(app.buffer()).toHaveTextContent("API プロバイダー Ollama Cloud");
  expect(app.buffer()).toHaveTextContent("モデル qwen3:cloud");
});

describe("Fireworks", () => {
  const fireworksModel = "deepseek-v4p1-flash-1214-ultrafast";
  const modelsWith =
    (fireworks: boolean, ollama = true) =>
    async (agent: string, apiProvider?: string | null) =>
      Response.json({
        models:
          agent === "claude" && apiProvider === "fireworks" && fireworks
            ? [
                {
                  id: fireworksModel,
                  displayName: `${fireworksModel} (既定)`,
                  isDefault: true,
                  apiProvider: "fireworks",
                },
              ]
            : [],
        apiProviders: [
          { id: "default", available: true },
          { id: "ollama-cloud", available: ollama },
          { id: "fireworks", available: fireworks },
        ],
      });

  it("（US-097）設定の「全体」で Claude Code の API プロバイダーに Fireworks を選ぶと deepseek-v4p1-flash-1214-ultrafast を保存し、モデルの候補はこの 1 件だけになる", async () => {
    const app = await setup([first], "/settings?project=p1", undefined, {
      models: modelsWith(true, false),
    });
    await act(async () => fireEvent.click(screen.getByRole("tab", { name: "全体" })));
    await app.select("API プロバイダー");
    await app.press("Enter");
    const providers = screen.getByRole("menu", { name: "API プロバイダーの選択肢" });
    expect(
      within(providers)
        .getAllByRole("menuitemradio")
        .map((item) => item.textContent),
    ).toEqual(["デフォルト", "Ollama Cloud", "Fireworks"]);
    await act(async () =>
      fireEvent.click(within(providers).getByRole("menuitemradio", { name: "Fireworks" })),
    );
    await waitFor(() =>
      expect(app.writes().at(-1)).toEqual({
        path: "/api/settings/agent",
        method: "PUT",
        body: { agent: "claude", apiProvider: "fireworks", model: fireworksModel },
      }),
    );
    await waitFor(() => expect(app.buffer()).toHaveTextContent(`モデル ${fireworksModel} (既定)`));
    await app.select("モデル");
    await app.press("Enter");
    const models = await screen.findByRole("menu", { name: "モデルの選択肢" });
    expect(
      within(models)
        .getAllByRole("menuitemradio")
        .map((item) => item.textContent),
    ).toEqual([`${fireworksModel} (既定)`]);
  });

  it("（US-097）FIREWORKS_API_KEY の無いランナーでは Fireworks を選べず、欄の下にキーを設定する案内が出る", async () => {
    const app = await setup([first], "/settings?project=p1", undefined, {
      models: modelsWith(false),
    });
    await act(async () => fireEvent.click(screen.getByRole("tab", { name: "全体" })));
    expect(
      await screen.findByText(
        "Fireworks を使うには、ランナーに FIREWORKS_API_KEY を設定して再起動してください。",
      ),
    ).toBeVisible();
    expect(
      screen.queryByText(
        "Ollama Cloud を使うには、ランナーに OLLAMA_API_KEY を設定して再起動してください。",
      ),
    ).toBeNull();
    await app.select("API プロバイダー");
    await app.press("Enter");
    expect(await screen.findByRole("menuitemradio", { name: "Fireworks" })).toBeDisabled();
    expect(screen.getByRole("menuitemradio", { name: "Ollama Cloud" })).toBeEnabled();
    expect(app.writes()).toEqual([]);
  });

  it("（US-097）プロジェクトだけで Fireworks を選ぶと、Fireworks の既定のモデルと接続先をまとめて保存する", async () => {
    const app = await setup([first], "/settings?project=p1", undefined, {
      models: modelsWith(true, false),
    });
    await app.select("API プロバイダー");
    await app.press("Enter");
    const providers = screen.getByRole("menu", { name: "API プロバイダーの選択肢" });
    await act(async () =>
      fireEvent.click(within(providers).getByRole("menuitemradio", { name: "Fireworks" })),
    );
    await waitFor(() =>
      expect(app.writes().at(-1)).toMatchObject({
        path: "/api/projects/p1",
        method: "PATCH",
        body: { apiProvider: "fireworks", model: fireworksModel },
      }),
    );
  });

  it("接続先の利用可否を確認しているあいだと確認に失敗したときは、接続先の共通の文を出す", async () => {
    const waiting: ((response: Response) => void)[] = [];
    await setup([first], "/settings?project=p1", undefined, {
      models: () => new Promise<Response>((resolve) => waiting.push(resolve)),
    });
    await act(async () => fireEvent.click(screen.getByRole("tab", { name: "全体" })));
    expect(await screen.findByText("接続先の利用可否を確認しています…")).toBeVisible();
    await act(async () => {
      for (const answer of waiting.splice(0)) answer(new Response(null, { status: 500 }));
    });
    expect(await screen.findByText("接続先の利用可否を確認できませんでした。")).toBeVisible();
  });
});

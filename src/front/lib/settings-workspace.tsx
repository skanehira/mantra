import { SWRConfig } from "swr";
import type { ReadyScreen, ScreenContent } from "../App";
import type { BufferController } from "../buffer/controller";
import {
  projectSettingsUrl,
  useProjectSection,
  useProjectSelection,
  useRegisteredProjects,
  type ProjectSectionOptions,
} from "../components/settings/project-section";
import { settingsPositionKey } from "../components/settings/SettingsForm";
import { HelpPage } from "../pages/help";
import { KeymapSettings } from "../components/settings/KeymapSettings";
import { openKeymapAction, resetKeymapAction, SettingsPage } from "../pages/settings";
import type { SettingsStore } from "./settings-store";
import { parseRoute, routeUrl, type Route } from "./routes";

async function openSettings(
  controller: BufferController,
  options: ProjectSectionOptions,
  name: string | undefined,
) {
  const opening = controller.screenOpening();
  const route = parseRoute(controller.options.url ?? "/");
  await options.projects.load();
  if (controller.screenOpening() !== opening) return;
  const { data, error } = options.projects.snapshot();
  if (name && error) throw new Error(error.message);
  const listed = data?.projects ?? [];
  const projectId =
    route.kind === "settings"
      ? new URLSearchParams(route.query).get("project")
      : route.kind === "project"
        ? route.id
        : route.kind === "conversation" && route.id
          ? options.projectForConversation?.(route.id)
          : undefined;
  let matched = name
    ? listed.find((project) => project.name === name)
    : listed.find(
        (project) =>
          project.id === projectId ||
          (route.kind === "conversation" &&
            project.conversations.some((item) => item.id === route.id)),
      );
  if (name && !matched) throw new Error(`${name} が見つかりません`);
  await controller.navigate(matched ? projectSettingsUrl(matched.id) : "/settings");
}

export function registerSettingsCommands(
  controller: BufferController,
  projects?: ProjectSectionOptions,
): () => void {
  const remove = [
    controller.actions.declareHelp([
      {
        name: "board.expand",
        label: "完了したカードをさらに表示する",
        group: "そのほか",
        where: "一覧とプロジェクトのボード",
        views: ["inbox", "project"],
      },
      {
        name: "project.conversation.start",
        label: "会話を始める",
        where: "プロジェクト",
        views: ["project"],
        group: "開く・戻る",
      },
      {
        name: "lifecycle.open-thread",
        label: "元の会話とスレッドを開く",
        where: "会話とスレッドの一覧",
        views: ["conversation-list"],
        group: "開く・戻る",
      },
      {
        name: "settings.project.register",
        label: "プロジェクトを登録する",
        where: "設定",
        views: ["settings"],
        group: "そのほか",
      },
      {
        name: "settings.project.usage",
        label: "利用量を見る",
        where: "設定",
        views: ["settings"],
        group: "そのほか",
      },
    ]),
    controller.commands.register({
      name: "h",
      label: "ヘルプ",
      run: () => controller.navigate("/help"),
    }),
    controller.commands.register({
      name: "help",
      label: "ヘルプ",
      run: () => controller.navigate("/help"),
    }),
    controller.commands.register({
      name: "set",
      label: "設定",
      run: (args) => {
        if (args.length > 1) throw new Error("使い方: :set <プロジェクト>");
        return projects
          ? openSettings(controller, projects, args[0])
          : controller.navigate("/settings");
      },
    }),
    controller.actions.register({
      name: openKeymapAction,
      label: "キーの割り当てを開く",
      group: "そのほか",
      where: "設定",
      views: ["settings"],
      run: () => {
        const query = new URLSearchParams(parseRoute(controller.options.url ?? "/settings").query);
        query.set("section", "keymap");
        return controller.navigate(routeUrl({ kind: "settings", query: query.toString() }));
      },
    }),
    controller.actions.register({
      name: resetKeymapAction,
      label: "キーの割り当てを既定に戻す",
      group: "そのほか",
      where: "設定",
      views: ["settings"],
      run: (context) => controller.confirmKeymapReset(context),
    }),
  ];
  return () => remove.forEach((unregister) => unregister());
}

type ProjectSettingsScreenProps = {
  controller: BufferController;
  store: SettingsStore;
  formatTime: (at: number) => string;
  projects: ProjectSectionOptions;
  selectedProject: string | null;
};

const settingsVisit = {
  provider: () => new Map(),
  revalidateOnFocus: false,
  revalidateOnReconnect: false,
  shouldRetryOnError: false,
};

function SettingsWithProjectSection(props: ProjectSettingsScreenProps) {
  const selection = useProjectSelection(props.projects, props.selectedProject);
  return (
    <SWRConfig value={settingsVisit}>
      <ProjectSettingsScreen {...props} selection={selection} />
    </SWRConfig>
  );
}

function ProjectSettingsScreen({
  controller,
  store,
  formatTime,
  projects,
  selectedProject,
  selection,
}: ProjectSettingsScreenProps & { selection: ReturnType<typeof useProjectSelection> }) {
  const section = useProjectSection(projects, controller, store, selectedProject, selection);
  const registered = useRegisteredProjects(projects);
  return (
    <SettingsPage
      store={store}
      formatTime={formatTime}
      projectSection={section}
      projectChoices={registered}
    />
  );
}

export function loadSettingsScreen(
  route: Route,
  controller: BufferController,
  store: SettingsStore,
  formatTime: (at: number) => string,
  projects?: ProjectSectionOptions,
): Promise<ScreenContent> | undefined {
  if (route.kind === "help")
    return Promise.resolve({
      kind: "ready",
      title: "ヘルプ",
      fullWindow: true,
      content: <HelpPage controller={controller} />,
    });
  if (route.kind === "settings") {
    const query = new URLSearchParams(route.query);
    const keymap = query.get("section") === "keymap";
    const back = () => {
      query.delete("section");
      const url = routeUrl({ kind: "settings", query: query.toString() });
      const entry = controller.options.newEntry?.(url);
      controller.positions.setPosition(settingsPositionKey(url, entry), {
        id: openKeymapAction,
        line: 0,
        column: 0,
        topLine: 0,
      });
      return controller.navigate(url, entry, true);
    };
    const screen: ReadyScreen = {
      kind: "ready",
      title: "設定",
      fullWindow: true,
      content: keymap ? (
        <KeymapSettings controller={controller} store={store} back={back} />
      ) : projects ? (
        <SettingsWithProjectSection
          controller={controller}
          store={store}
          formatTime={formatTime}
          projects={projects}
          selectedProject={query.get("project")}
        />
      ) : (
        <SettingsPage store={store} formatTime={formatTime} />
      ),
    };
    return store.open().then(
      () => screen,
      (error: unknown) => {
        const revision = store.readRevision();
        return {
          kind: "error",
          error: {
            code: "network_error",
            message: error instanceof Error ? error.message : "設定を読み込めませんでした。",
          },
          cached: store.snapshot() ? screen : undefined,
          recovery: {
            subscribe: store.subscribe,
            snapshot: () => (store.readRevision() === revision ? undefined : screen),
          },
        };
      },
    );
  }
}

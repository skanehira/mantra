import type { DshStatus } from "../../shared/settings/settings-schema";
import { dshUnavailable } from "../../shared/agent";
import { useContext, useSyncExternalStore } from "react";
import {
  harnessVersionParts,
  harnessVersionText,
  type HarnessView,
} from "../../shared/settings/harness";
import { defaultLeader } from "../../shared/settings/key-notation";
import { displayKeys } from "../buffer/keymap/notation";

import { keymapFields } from "../components/settings/keymap-fields";

import { BufferControllerContext } from "../buffer/controller";

import type { RefreshState } from "../components/settings/harness-refresh";
import { Frame } from "../buffer/Frame";
import type { SaveField } from "../buffer/line";
import { SettingsForm, type Group } from "../components/settings/SettingsForm";
import type { SettingsStore } from "../lib/settings-store";
import { restoreAction } from "../lib/settings-restore";
import type { ProjectChoice, ProjectSection } from "../components/settings/project-section";
import type { StartProject } from "../lib/conversation/start-modal";
import type { ListingResource } from "../lib/inbox-store";
import type { Route } from "../lib/routes";
import type { ProjectsResponse } from "../../shared/inbox/schema";
import { Skeleton } from "../shell/loading";
import { WindowError } from "../shell/ShellBoundary";

export const openKeymapAction = "settings.keymap-open";
export const resetKeymapAction = "settings.keymap-reset";
const dshField = "settings.dsh";
function dshDescription({ status, path, version }: DshStatus) {
  switch (status) {
    case "none":
      return "未設定 (DeepSeek Harness を選べません)";
    case "ready":
      return version ? `使える (${version})` : "使える";
    case "not_built":
      return `ビルドされていません。${path} で pnpm run build を実行してください。`;
    case "missing":
      return `見つかりません: ${path}`;
  }
}
const harnessField = "settings.harness";
const improvementPrefix = "settings.improvement.";
const refreshAction = "settings.refresh";
const refreshLabel = (state: RefreshState) =>
  state.kind === "pending" ? "ハーネスを更新中" : "ハーネスを更新する";

function harnessVersionRow(
  view: HarnessView,
  formatTime: (at: number) => string,
  state: RefreshState,
  blocked: boolean,
  update: () => void,
) {
  if (!view.repository) return harnessVersionText(view, formatTime);
  const { value, failure } = harnessVersionParts(view, formatTime);
  const pending = state.kind === "pending";
  const result =
    failure ??
    (state.kind === "done"
      ? state.result === "updated"
        ? "✓ 更新しました"
        : "✓ すでに最新版です"
      : null);
  const label = pending ? "更新中…" : "更新する";
  return (
    <div className="pr-inline">
      {value}
      {"  "}
      <button
        type="button"
        className="pr-btn"
        data-focus={refreshAction}
        disabled={blocked}
        aria-disabled={pending || blocked}
        aria-label={refreshLabel(state)}
        onClick={(e) => {
          if (!pending && !blocked && e.detail < 2) update();
        }}
      >
        <svg
          aria-hidden="true"
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M3 12a9 9 0 0 1 15-6.7L21 8M21 3v5h-5M21 12a9 9 0 0 1-15 6.7L3 16M3 21v-5h5" />
        </svg>
        {label}
      </button>
      {result ? (
        <>
          <span>{"  "}</span>
          <span role="status" className={failure ? "text-wait" : "text-done"}>
            {result}
          </span>
        </>
      ) : null}
    </div>
  );
}

export function settingsProject(
  projects: Pick<ListingResource<ProjectsResponse>, "snapshot">,
  route: Route,
): StartProject | null {
  if (route.kind !== "settings") return null;
  const id = new URLSearchParams(route.query).get("project");
  const found = projects.snapshot().data?.projects.find((project) => project.id === id);
  return found ? { id: found.id, name: found.name } : null;
}

export function SettingsPage({
  store,
  formatTime,
  projectSection,
  projectChoices = [],
}: {
  store: SettingsStore;
  formatTime: (at: number) => string;
  projectSection?: ProjectSection;
  projectChoices?: readonly ProjectChoice[] | string;
}) {
  const controller = useContext(BufferControllerContext)!;
  const { actions } = controller;
  const leader = useSyncExternalStore(controller.subscribe, () => controller.leader);
  useSyncExternalStore(actions.subscribe, actions.snapshot);
  const settings = useSyncExternalStore(store.subscribe, store.snapshot);
  const refresh = useSyncExternalStore(store.subscribeHarness, store.refreshState);
  const saving = useSyncExternalStore(store.subscribe, store.savingHarness);
  const editing = useSyncExternalStore(
    controller.subscribe,
    () => controller.snapshot().editingSetting === harnessField,
  );
  const saveField: SaveField = async (name, value, editScope, draft) => {
    const send = async () => {
      if (name === dshField) return store.saveDsh(String(value).trim() || null);
      if (name === harnessField) return store.saveHarness(String(value).trim() || null);
      if (name.startsWith(improvementPrefix) && settings) {
        const saved = settings.improvement;
        const key = name.slice(improvementPrefix.length);
        return store.saveImprovement({
          enabled: key === "enabled" ? value === true || value === "true" : saved.enabled,
          agent:
            key === "agent"
              ? value === "codex"
                ? "codex"
                : "claude"
              : saved.agentSaved
                ? saved.agent
                : null,
          personalRepository:
            key === "personalRepository" ? String(value).trim() : saved.personalRepository,
          personalPaths: key === "personalPaths" ? String(value).trim() : saved.personalPaths,
          sukunaProject: key === "sukunaProject" ? String(value) || null : saved.sukunaProject,
        });
      }
      if (!projectSection?.saveField) throw new Error("この欄は書き換えられません");
      return projectSection.saveField(name, value, editScope);
    };
    if (projectSection?.saves && !name.startsWith("workspace:"))
      return projectSection.saves.write(name, value, editScope, send, draft);
    await send();
  };
  if (!settings || projectSection?.waitingForProject)
    return (
      <Frame title="設定" side="main">
        <Skeleton side="main" />
      </Frame>
    );
  if (projectSection?.missingProject && projectSection.startAtProject)
    return (
      <Frame title="設定" side="main">
        <WindowError
          message={
            projectSection.problem ?? "プロジェクトが見つかりません。一覧から選び直してください。"
          }
          {...projectSection.missingProject}
        />
      </Frame>
    );
  const { backup, keymap } = settings;
  const days = backup.items.filter((item) => item.kind === "daily").length;
  const detail =
    backup.lastError !== null
      ? `失敗${backup.lastAt === null ? "" : " " + formatTime(backup.lastAt)} ${backup.lastError}`
      : backup.lastAt === null || !backup.items.length
        ? "まだありません"
        : `${formatTime(backup.lastAt)}、${days} 日分`;
  const run = (action: string) => {
    if (controller.busy("main")) return;
    if (
      action === openKeymapAction ||
      action.startsWith("settings.project.github-import:") ||
      action === "settings.project.usage"
    )
      controller.pushJump("main", 0);
    void controller.runMenu("main", () => controller.run(action));
  };
  function actionRow(action: string, label: string, danger = false) {
    return {
      label,
      content: (
        <button
          type="button"
          className={"pr-btn pr-action" + (danger ? " pr-danger" : "")}
          data-focus={action}
          onClick={() => run(action)}
        >
          {label}
        </button>
      ),
    };
  }
  function flow(label: string, paused: boolean, action: string) {
    const operation = paused ? "再開する" : "一時停止する";
    return {
      label,
      keywords: operation,
      content: (
        <div className="pr-control">
          <span className={"pr-live" + (paused ? " off" : "")}>{paused ? "停止中" : "動作中"}</span>
          <button type="button" className="pr-btn" data-focus={action} onClick={() => run(action)}>
            {operation}
          </button>
        </div>
      ),
    };
  }
  const global: Group[] = [
    ...(projectSection
      ? [
          {
            heading: "自動フロー",
            description: "すべてのプロジェクトに適用します。",
            rows: [flow("全プロジェクト", settings.flowPaused, projectSection.flowAction)],
          },
        ]
      : []),
    {
      heading: "ハーネス",
      description: "AI が使うスキルと作業手順を管理します。",
      rows: [
        {
          label: "リポジトリ",
          field: {
            name: harnessField,
            label: "リポジトリ",
            type: "text",
            value: settings.harness.repository ?? "",
            editable: true,
            allowEmpty: true,
            emptyLabel: "未設定",
            resumeSave: () => projectSection?.saves?.resume(harnessField),
          },
        },
        {
          label: "ハーネスの版",
          keywords: settings.harness.repository ? refreshLabel(refresh) : "",
          pendingAction: refresh.kind === "pending" ? refreshAction : undefined,
          content: harnessVersionRow(
            settings.harness,
            formatTime,
            refresh,
            editing || saving,
            () => void store.updateHarness(editing),
          ),
        },
      ],
    },
    {
      heading: "DeepSeek Harness",
      description: "手元にある DeepSeek Harness のディレクトリを指定します。",
      rows: [
        {
          label: "置き場所",
          field: {
            name: dshField,
            label: "置き場所",
            type: "text",
            value: settings.dsh.path ?? "",
            editable: true,
            allowEmpty: true,
            emptyLabel: "未設定",
            resumeSave: () => projectSection?.saves?.resume(dshField),
          },
          content: <p className="break-all text-muted">{dshDescription(settings.dsh)}</p>,
        },
      ],
    },
    {
      heading: "改善",
      description: "閉じた会話から教訓を拾い、ハーネスと規約を直す改善案を作ります。",
      rows: [
        {
          label: "改善",
          field: {
            name: `${improvementPrefix}enabled`,
            label: "改善",
            type: "toggle",
            value: settings.improvement.enabled,
            options: [
              { value: "true", label: "動かす" },
              { value: "false", label: "止める" },
            ],
            editable: true,
          },
          content: (
            <span>
              毎日 04:00 (最終:{" "}
              {settings.improvement.state.lastFullStartedAt === null
                ? "まだありません"
                : formatTime(settings.improvement.state.lastFullStartedAt)}
              )
              {settings.improvement.state.lastError ? (
                <span className="ml-2 text-wait">
                  最後の回の失敗: {settings.improvement.state.lastError}
                </span>
              ) : null}
            </span>
          ),
        },
        {
          label: "改善の AI",
          field: {
            name: `${improvementPrefix}agent`,
            label: "改善の AI",
            type: "choice",
            value: settings.improvement.agent,
            options: [
              { value: "claude", label: "Claude Code" },
              { value: "codex", label: "Codex" },
            ],
            editable: true,
          },
        },
        {
          label: "個人の指示のリポジトリ",
          field: {
            name: `${improvementPrefix}personalRepository`,
            label: "個人の指示のリポジトリ",
            type: "text",
            value: settings.improvement.personalRepository,
            editable: true,
            allowEmpty: true,
            emptyLabel: "未設定",
          },
        },
        {
          label: "個人の指示の対象のパス",
          field: {
            name: `${improvementPrefix}personalPaths`,
            label: "個人の指示の対象のパス",
            type: "text",
            value: settings.improvement.personalPaths,
            editable: true,
            allowEmpty: true,
            emptyLabel: "リポジトリ全体",
          },
        },
        typeof projectChoices === "string"
          ? { label: "sukuna のプロジェクト", content: projectChoices }
          : {
              label: "sukuna のプロジェクト",
              field: {
                name: `${improvementPrefix}sukunaProject`,
                label: "sukuna のプロジェクト",
                type: "choice",
                value: projectChoices.some(({ id }) => id === settings.improvement.sukunaProject)
                  ? settings.improvement.sukunaProject!
                  : "",
                options: [
                  { value: "", label: "選ばない" },
                  ...projectChoices.map((project) => ({ value: project.id, label: project.name })),
                ],
                editable: true,
              },
            },
      ],
    },
    {
      heading: "バックアップ",
      description: "issue や会話を過去の状態に戻せます。",
      rows: [
        { label: "自動バックアップ", content: "毎日 " + backup.schedule },
        { label: "前回の保存", content: detail },
        actionRow(restoreAction, "バックアップから復元する"),
      ],
    },
    {
      heading: "キーの割り当て",
      description: "実際にキーを押して操作を登録します。",
      rows: [
        { label: "プレフィックス", content: displayKeys(keymap.leader ?? defaultLeader) },
        { label: "変更した項目", content: keymapFields(keymap, actions).count + " 件" },
        actionRow(openKeymapAction, "キーの割り当てを開く"),
      ],
    },
  ];
  const fields = projectSection?.fields ?? {};
  const field = (id: string) => ({
    label: fields[id].label,
    field: fields[id],
    keywords:
      fields[id].type === "multi"
        ? fields[id].options?.map((option) => option.label).join(" ")
        : undefined,
    content:
      id === "agent" && settings.dsh.status !== "ready" ? (
        <p className="text-muted">{dshUnavailable}</p>
      ) : id === "apiProvider" ? (
        projectSection?.providerNotes?.map((note) => (
          <p key={note} className="text-wait">
            {note}
          </p>
        ))
      ) : id === "model" ? (
        projectSection?.notes.map((note) => (
          <p className="text-wait" key={note}>
            {note}
          </p>
        ))
      ) : undefined,
  });
  const management =
    projectSection?.management.map((item) => actionRow(item.action, item.label, item.danger)) ?? [];
  const project: Group[] = projectSection?.project
    ? [
        {
          heading: "AI の実行",
          description: "次に開始または再開する会話と自動フローに適用します。",
          rows: ["agent", "apiProvider", "model", "permissionMode"].map(field),
        },
        {
          heading: "自動フロー",
          description: projectSection.project.name + " で AI に任せる段階を選びます。",
          rows: [
            flow(
              "このプロジェクト",
              projectSection.project.flowPaused,
              projectSection.projectFlowAction!,
            ),
            field("autoStages"),
            field("implConcurrency"),
          ],
        },
        {
          heading: "設計と merge",
          description: "設計書の反映方法と、新しい issue の merge 前の確認を設定します。",
          rows: ["designMergeMode", "confirmBeforeMergeDefault"].map(field),
        },
        {
          heading: "プロジェクト",
          description: "登録先とリポジトリの情報です。",
          rows: ["name", "workspace", "path", "usesGithub", "defaultBranch"].map(field),
        },
        { heading: "プロジェクトの管理", description: "", rows: management },
      ]
    : projectSection?.missingProject
      ? [
          {
            heading: "プロジェクト",
            description: "",
            rows: [
              {
                label: "読み込み失敗",
                keywords: "一覧へ戻る 再読み込み",
                content: (
                  <WindowError
                    focusPrefix="settings.project"
                    message={projectSection.problem!}
                    {...projectSection.missingProject}
                  />
                ),
              },
            ],
          },
        ]
      : [
          {
            heading: "プロジェクト",
            description: projectSection?.loading
              ? "プロジェクトを読み込み中"
              : "プロジェクトはまだありません",
            rows: projectSection?.loading ? [] : management,
          },
        ];
  return (
    <Frame
      title="設定"
      side="main"
      aside={
        <span className="pr-hint">
          {["h", "l"]
            .filter((key) => key !== leader)
            .map((key) => (
              <kbd key={key}>{key}</kbd>
            ))}
          <span>タブ切り替え</span>
          {["j", "k"]
            .filter((key) => key !== leader)
            .map((key) => (
              <kbd key={key}>{key}</kbd>
            ))}
          <span>移動</span>
          <kbd>Tab</kbd>
          <span>次の項目</span>
          <kbd>Enter</kbd>決定
        </span>
      }
    >
      <SettingsForm
        controller={controller}
        global={global}
        project={project}
        section={projectSection}
        save={saveField}
      />
    </Frame>
  );
}

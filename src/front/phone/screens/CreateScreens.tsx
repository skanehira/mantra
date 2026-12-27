import { useRef, useState, useSyncExternalStore } from "react";
import useSWR from "swr";
import type { ConversationWorkspaceChoice } from "../../../shared/conversation/api";
import { Footer, primaryButton, Sheet, SheetButton, TopBar } from "../parts";
import type { PhoneServices } from "../PhoneApp";
import type { PhoneNavigation } from "../routes";

const reason = (error: unknown) => (error instanceof Error ? error.message : "操作に失敗しました");
const field = "block text-[16px]";
const fieldName = "mb-1 block text-xs font-bold text-muted";
const control = "h-11 w-full rounded border border-line bg-surface px-3";

export function CreateButton({ navigation }: { navigation: PhoneNavigation }) {
  const open = useSyncExternalStore(navigation.subscribe, navigation.sheet) === "create";
  return (
    <>
      <button
        type="button"
        aria-label="作る"
        className="button-content h-11 min-w-11 text-accent"
        onClick={() => navigation.openSheet("create")}
      >
        <span aria-hidden="true" className="button-icon button-icon-add" />
      </button>
      {open ? (
        <Sheet title="作る" onClose={navigation.closeSheet}>
          <SheetButton
            label="会話を始める"
            onPress={() => navigation.openOverlay({ kind: "start", project: null })}
          />
        </Sheet>
      ) : null}
    </>
  );
}

export function StartButton({
  navigation,
  project,
}: {
  navigation: PhoneNavigation;
  project: string;
}) {
  return (
    <button
      type="button"
      aria-label="会話を始める"
      className="button-content h-11 min-w-11 text-accent"
      onClick={() => navigation.openOverlay({ kind: "start", project })}
    >
      <span aria-hidden="true" className="button-icon button-icon-add" />
    </button>
  );
}

function useProjects(services: PhoneServices) {
  const { projects } = services.inbox;
  return useSyncExternalStore(projects.subscribe, projects.snapshot).data?.projects ?? [];
}

type Workspace = "new_worktree" | "project" | `worktree:${string}`;

function workspaceChoice(value: Workspace): ConversationWorkspaceChoice {
  if (value === "new_worktree" || value === "project") return { kind: value };
  return { kind: "worktree", worktreeId: value.slice("worktree:".length) };
}

export function StartConversationScreen({
  project: initial,
  services,
}: {
  project: string | null;
  services: PhoneServices;
}) {
  const { navigation } = services;
  const projects = useProjects(services);
  const [project, setProject] = useState(initial ?? "");
  const [workspace, setWorkspace] = useState<Workspace>("new_worktree");
  const [busy, setBusy] = useState(false);
  const shown = useRef(true);
  const { data: worktrees, error: worktreesError } = useSWR(
    project ? ["phone-worktrees", project] : null,
    () => services.worktrees(project),
  );
  const start = async () => {
    setBusy(true);
    const choice = workspaceChoice(workspace);
    try {
      const { conversation, notice } = await services.startConversation(project, choice);
      if (shown.current) {
        if (notice) services.flash.show(notice);
        navigation.replace(`/conversations/${encodeURIComponent(conversation.id)}`, {
          focusInput: true,
        });
        return;
      }
      const started =
        choice.kind === "new_worktree"
          ? `worktree ${conversation.worktree?.name ?? ""} を作り始め、その中で会話を始めました`
          : `${conversation.projectName} で会話を始めました`;
      services.flash.show([started, notice].filter(Boolean).join("。"));
    } catch (error) {
      services.flash.show(reason(error));
      setBusy(false);
    }
  };
  return (
    <>
      <TopBar title="会話を始める" onBack={navigation.back} />
      <main
        ref={() => {
          shown.current = true;
          return () => {
            shown.current = false;
          };
        }}
        className="flex flex-1 flex-col gap-3 overflow-y-auto px-4 py-3"
      >
        <label className={field}>
          <span className={fieldName}>プロジェクト</span>
          <select
            aria-label="プロジェクト"
            value={project}
            disabled={busy}
            className={control}
            onChange={(event) => {
              setProject(event.target.value);
              setWorkspace("new_worktree");
            }}
          >
            <option value="">選んでください</option>
            {projects.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className={field}>
          <span className={fieldName}>作業する場所</span>
          <select
            aria-label="作業する場所"
            value={workspace}
            disabled={busy}
            className={control}
            onChange={(event) => setWorkspace(event.target.value as Workspace)}
          >
            <option value="new_worktree">新しい worktree</option>
            <option value="project">プロジェクトのディレクトリ</option>
            {(worktrees ?? [])
              .filter((item) => item.origin !== "main" && item.id !== null)
              .map((item) => (
                <option key={item.id} value={`worktree:${item.id}`}>
                  既存の worktree: {item.name}
                </option>
              ))}
          </select>
        </label>
        {worktrees === undefined && worktreesError ? (
          <p className="text-[14px] text-wait">
            既存の worktree を読めませんでした: {reason(worktreesError)}
          </p>
        ) : null}
      </main>
      <Footer>
        <button
          type="button"
          disabled={busy || !project}
          className={primaryButton}
          onClick={() => void start()}
        >
          {busy ? "始めています…" : project ? "始める" : "プロジェクトを選ぶと始められる"}
        </button>
      </Footer>
    </>
  );
}

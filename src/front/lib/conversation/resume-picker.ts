import type { ReactNode } from "react";
import { cliOpenConflictSchema, type CliWorkspace } from "../../../shared/conversation/cli-session";
import { formatElapsed } from "../../../shared/inbox/elapsed";
import type { FixedAgent } from "../../../shared/agent";
import type { BufferController, FeatureModal } from "../../buffer/controller";
import { handleFinderKey, moveFinderFocus } from "../../components/conversation/ConversationFinder";
import type { ImeBinding, ImeEditorHandle, ImeStatus } from "../../ime/input-ime";
import { conversationStatus, conversationUrl } from "../lifecycle/rows";
import { ConversationApiError } from "./api";
import { stepCliImport, type CliImportEvent, type CliImportState } from "./import-cli-transition";
import type { ResumeApi, ResumePreview } from "./resume-api";
import { searchResumeCandidates } from "./resume-search";
import {
  initialResume,
  isResumeRequest,
  stepResume,
  type ResumeEvent,
  type ResumeSlot,
} from "./resume-transition";
import type { StartProject } from "./start-modal";
import { emptyPreviewView, type PreviewView } from "./types";

export const sourceNames = { mantra: "Mantra", claude: "Claude Code", codex: "Codex CLI" };
export const sources = ["mantra", "claude", "codex"] as const;
type Source = (typeof sources)[number];
export type ResumeCandidate = {
  id: string;
  title: string;
  source?: Source;
  lastActivityAt?: number;
  status?: string;
};
type Worktree = Awaited<ReturnType<ResumeApi["workspaces"]>>[number];
type ListState = "loading" | "ready" | "failed";
type View = {
  project: StartProject | null;
  query: string;
  candidates: ResumeCandidate[];
  selected: ResumeCandidate | undefined;
  count: number;
  now: number;
  load: Partial<Record<ResumeSlot, ListState>>;
  preview: ResumePreview | null;
  previewKey: number;
  previewView: PreviewView;
  problem: string | null;
  retryAttempt?: { id: string; message: string };
  importState: CliImportState;
  worktrees: Worktree[];
  ime: { status: ImeStatus; preedit: boolean };
};
const noTitle = "(題名なし)";
const candidateKey = ({ id, source }: ResumeCandidate) => `${source ?? "project"}:${id}`;
const currentMessage = (error: unknown) =>
  error instanceof Error ? error.message : "CLI の会話を引き継げませんでした。";

export class ResumePicker {
  private readonly controller: BufferController;
  private readonly api: ResumeApi;
  private readonly now: () => number;
  readonly modal: FeatureModal;
  private machine = initialResume;
  private readonly watches = new Set<() => void>();
  private readonly requests = new Map<ResumeSlot, AbortController>();
  private readonly sourceCursors: Partial<Record<FixedAgent, string | null>> = {};
  private readonly all: Partial<Record<Source | "projects", ResumeCandidate[]>> = {};
  private readonly removed = new Set<string>();
  private stop: (() => void) | undefined;
  private nextRequest = 0;
  private importOperation = 0;
  private state: View;
  readonly ime: ImeBinding | undefined;
  search: ImeEditorHandle | null = null;
  workspaceDefault: HTMLButtonElement | null = null;
  dialog: HTMLElement | null = null;
  previewPane: HTMLDivElement | null = null;

  constructor(
    controller: BufferController,
    api: ResumeApi,
    now: () => number,
    project: StartProject | null,
    view: (picker: ResumePicker) => ReactNode,
    ime?: ImeBinding,
  ) {
    this.controller = controller;
    this.api = api;
    this.now = now;
    this.ime = ime;
    this.state = {
      project,
      query: "",
      candidates: [],
      selected: undefined,
      count: 0,
      now: now(),
      load: {},
      preview: null,
      previewKey: 0,
      previewView: emptyPreviewView(),
      problem: null,
      importState: "idle",
      worktrees: [],
      ime: { status: "off", preedit: false },
    };
    this.modal = { content: view(this), receiveKey: this.receiveKey };
  }
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.watches.add(listener);
    return () => {
      this.watches.delete(listener);
    };
  };
  toolResultContent(id: string, seq: number, signal?: AbortSignal) {
    return this.api.toolResultContent(id, seq, signal);
  }
  notifyError(message: string) {
    this.controller.notify(message, "error");
  }
  private set(patch: Partial<View>) {
    this.state = { ...this.state, ...patch };
    this.watches.forEach((listener) => listener());
  }
  setImeState = (next: { status: ImeStatus; preedit: boolean }) => {
    if (this.state.ime.status === next.status && this.state.ime.preedit === next.preedit) return;
    this.set({ ime: next });
  };
  private step(event: ResumeEvent) {
    const { state, effects } = stepResume(this.machine, event);
    this.machine = state;
    if (effects.includes("abort")) {
      this.requests.forEach((request) => request.abort());
      this.requests.clear();
    }
    if (effects.includes("listProjects")) void this.loadProjects();
    if (effects.includes("listConversations")) this.loadConversations();
    return effects;
  }
  private importStep(event: CliImportEvent) {
    const result = stepCliImport(this.state.importState, event);
    if (this.state.importState !== result.state) {
      this.set({ importState: result.state });
      this.controller.setModalInsert(this.modal, result.state === "idle");
    }
    return result.effect;
  }
  open(): boolean {
    if (this.machine.mode !== "closed") return true;
    if (!this.controller.openModal(this.modal)) return false;
    this.stop = this.controller.subscribe(() => {
      if (this.controller.snapshot().modal !== this.modal) this.dismiss("navigate");
    });
    this.controller.setModalInsert(this.modal, true);
    const effects = this.step({ kind: "open", project: this.state.project !== null });
    if (this.state.importState !== "idle") {
      this.importOperation++;
      this.set({ importState: "idle" });
    }
    if (effects.includes("restoreState")) this.reloadLoading();
    return true;
  }
  private reloadLoading() {
    const { load, selected } = this.state;
    if (load.projects === "loading") void this.loadProjects();
    if (load.mantra === "loading") void this.loadMantra();
    if (load.claude === "loading") void this.loadCli("claude");
    if (load.codex === "loading") void this.loadCli("codex");
    if (load.preview === "loading" && selected) this.loadPreview(selected);
  }
  close = () => this.dismiss("close");
  backdrop = () => this.dismiss("backdrop");
  private dismiss(reason: "close" | "backdrop" | "navigate") {
    if (this.machine.mode === "closed") return;
    const effect = this.importStep(reason);
    if (effect === "back") {
      this.requests.get("workspaces")?.abort();
      this.set({ problem: this.state.retryAttempt?.message ?? null });
      return;
    }
    this.stop?.();
    this.stop = undefined;
    const effects = this.step({ kind: reason === "navigate" ? "navigate" : "close" });
    if (effects.includes("restore")) this.controller.closeModal(this.modal);
  }
  private async navigate(id: string) {
    this.stop?.();
    this.stop = undefined;
    this.step({ kind: "navigate" });
    this.controller.closeModal(this.modal, false);
    await this.controller.navigate(conversationUrl(id));
  }

  private setLoad(slot: ResumeSlot, value: ListState) {
    this.set({ load: { ...this.state.load, [slot]: value } });
  }
  private async read<T>(
    slot: ResumeSlot,
    operation: (signal: AbortSignal) => Promise<T>,
    success: (value: T) => void,
    failed?: (error: unknown) => void,
  ) {
    this.requests.get(slot)?.abort();
    const request = new AbortController();
    const id = ++this.nextRequest;
    this.requests.set(slot, request);
    if (this.step({ kind: "request", slot, id }).includes("loading")) this.setLoad(slot, "loading");
    const current = () => !request.signal.aborted && isResumeRequest(this.machine, slot, id);
    try {
      const value = await operation(request.signal);
      if (current() && this.step({ kind: "response", slot, id }).includes("accept")) {
        this.setLoad(slot, "ready");
        success(value);
      }
    } catch (error) {
      if (current() && this.step({ kind: "failure", slot, id }).includes("showFailure")) {
        this.setLoad(slot, "failed");
        failed?.(error);
      }
    } finally {
      if (this.requests.get(slot) === request) this.requests.delete(slot);
    }
  }

  private setProject(project: StartProject | null, problem: string | null = null) {
    for (const source of sources) delete this.all[source];
    delete this.all.projects;
    for (const source of ["claude", "codex"] as const) delete this.sourceCursors[source];
    this.removed.clear();
    this.set({
      project,
      query: "",
      candidates: [],
      selected: undefined,
      count: 0,
      now: this.now(),
      preview: null,
      previewView: emptyPreviewView(),
      load: {},
      problem,
      retryAttempt: undefined,
      worktrees: [],
      ime: { ...this.state.ime, preedit: false },
    });
    this.step({ kind: "chooseProject", project: project !== null });
  }
  chooseProject = () => this.setProject(null);
  private projectMissing = (error: unknown) => {
    if (error instanceof ConversationApiError && error.status === 404) {
      this.importStep("navigate");
      this.setProject(null, "プロジェクトが見つかりません");
    }
  };
  private loadProjects() {
    return this.read(
      "projects",
      (signal) => this.api.projects(signal),
      (projects) => {
        this.all.projects = projects.map(({ id, name }) => ({ id, title: name }));
        this.refreshCandidates();
      },
    );
  }
  private loadConversations() {
    void this.loadMantra();
    for (const agent of ["claude", "codex"] as const) void this.loadCli(agent);
  }
  private loadMantra() {
    const project = this.state.project!;
    return this.read(
      "mantra",
      (signal) => this.api.listMantra(project.id, signal),
      ({ conversations }) => {
        this.all.mantra = conversations.map((row) => ({
          id: row.id,
          title: row.title || noTitle,
          source: "mantra",
          status: conversationStatus(row),
          lastActivityAt: row.lastActivityAt,
        }));
        this.refreshCandidates();
      },
      this.projectMissing,
    );
  }
  private loadCli(agent: FixedAgent) {
    const project = this.state.project!;
    return this.read(
      agent,
      async (signal) => {
        let cursor = this.sourceCursors[agent] ?? null;
        const seen = new Set<string | null>();
        do {
          seen.add(cursor);
          const page = await this.api.listCli(project.id, agent, cursor, signal);
          signal.throwIfAborted();
          const combined = new Map(
            (this.all[agent] ?? []).map((candidate) => [candidate.id, candidate]),
          );
          for (const row of page.sessions)
            combined.set(row.id, { ...row, title: row.title || noTitle, source: agent });
          this.all[agent] = [...combined.values()];
          cursor = page.nextCursor;
          this.sourceCursors[agent] = cursor;
          this.refreshCandidates();
          if (seen.has(cursor) && cursor !== null)
            throw new Error("CLI の候補のページが進みませんでした。");
        } while (cursor !== null);
      },
      () => {},
      this.projectMissing,
    );
  }
  private refreshCandidates(reset = false, allowAuto = true) {
    const all = this.state.project
      ? sources
          .flatMap((source) => this.all[source] ?? [])
          .filter((candidate) => !this.removed.has(candidateKey(candidate)))
          .sort((a, b) => b.lastActivityAt! - a.lastActivityAt!)
      : (this.all.projects ?? []);
    const candidates = searchResumeCandidates(all, this.state.query);
    const selected = this.state.selected;
    const kept =
      !reset &&
      selected &&
      candidates.find((candidate) => candidateKey(candidate) === candidateKey(selected));
    const canSelectFirst = allowAuto && (!this.state.project || !this.state.problem);
    const next = kept || (canSelectFirst ? candidates[0] : undefined);
    this.set({ candidates, count: all.length, selected: next });
    if (next && (!selected || candidateKey(selected) !== candidateKey(next)))
      this.loadPreview(next);
  }

  input = (query: string) => {
    if (this.state.importState !== "idle") return;
    this.set({ query, problem: null, retryAttempt: undefined });
    this.refreshCandidates(true);
    if (!this.state.selected) this.clearPreview();
  };
  pick = (candidate: ResumeCandidate) => {
    if (this.state.importState !== "idle") return;
    this.search?.cancel();
    if (candidate.source === undefined) {
      this.setProject({ id: candidate.id, name: candidate.title });
      return;
    }
    this.selectCandidate(candidate);
  };
  private selectCandidate(candidate: ResumeCandidate) {
    this.search?.focus();
    if (candidate === this.state.selected) return;
    this.set({ selected: candidate, problem: null, retryAttempt: undefined });
    if (candidate.source !== undefined) this.loadPreview(candidate);
  }
  private clearPreview() {
    this.requests.get("preview")?.abort();
    this.set({ preview: null, previewView: emptyPreviewView() });
    this.setLoad("preview", "ready");
  }
  private loadPreview(candidate: ResumeCandidate) {
    if (!candidate.source || !this.state.project) return;
    const { id, source } = candidate;
    const project = this.state.project.id;
    this.set({
      preview: null,
      previewKey: this.state.previewKey + 1,
      previewView: emptyPreviewView(),
    });
    void this.read(
      "preview",
      (signal) =>
        source === "mantra"
          ? this.api.previewMantra(id, signal)
          : this.api.previewCli(project, source, id, signal),
      (preview) => this.set({ preview }),
      (error) => {
        if (!(error instanceof ConversationApiError) || error.status !== 404) return;
        this.removed.add(candidateKey(candidate));
        this.set({
          selected: undefined,
          previewView: emptyPreviewView(),
          problem: "会話が見つかりません",
        });
        this.refreshCandidates(false, false);
        this.setLoad("preview", "ready");
        if (source === "mantra") void this.loadMantra();
        else {
          delete this.sourceCursors[source];
          void this.loadCli(source);
        }
      },
    );
  }
  retry = (slot: ResumeSlot) => {
    (slot === "workspaces" ? this.workspaceDefault : this.search)?.focus();
    if (slot === "projects") void this.loadProjects();
    else if (slot === "mantra") void this.loadMantra();
    else if (slot === "claude" || slot === "codex") void this.loadCli(slot);
    else if (slot === "preview" && this.state.selected) this.loadPreview(this.state.selected);
    else if (slot === "workspaces") this.loadWorkspaces();
  };

  get canOpen() {
    const { selected, importState, load, retryAttempt } = this.state;
    return (
      !!selected &&
      !retryAttempt &&
      importState === "idle" &&
      (!selected.source || selected.source === "mantra" || load.preview === "ready")
    );
  }
  confirm = () => {
    const candidate = this.state.selected;
    if (!candidate || !this.canOpen) return;
    this.search?.cancel();
    switch (candidate.source) {
      case undefined:
        this.pick(candidate);
        break;
      case "mantra":
        void this.navigate(candidate.id);
        break;
      default:
        void this.openCli(candidate, "open");
    }
  };
  chooseWorkspace = (workspace: CliWorkspace) => {
    if (this.state.selected) void this.openCli(this.state.selected, "send", workspace);
  };
  retryFork = () => {
    if (this.state.selected) void this.openCli(this.state.selected, "open");
  };
  private loadWorkspaces() {
    const project = this.state.project!;
    void this.read(
      "workspaces",
      (signal) => this.api.workspaces(project.id, signal),
      (worktrees) =>
        this.set({
          worktrees: worktrees.filter((tree) => tree.origin === "user" && !tree.missing),
        }),
      this.projectMissing,
    );
  }
  private async openCli(
    candidate: ResumeCandidate,
    action: "open" | "send",
    workspace?: CliWorkspace,
  ) {
    const { source, id } = candidate;
    const { project, retryAttempt } = this.state;
    if (!project || source === undefined || source === "mantra") return;
    this.search?.focus();
    if (this.importStep(action) !== "send") return;
    const token = ++this.importOperation;
    this.set({ problem: null });
    try {
      const { conversationId } = await this.api.openCli(project.id, source, id, {
        workspace,
        retryUnknownAttemptId: retryAttempt?.id,
      });
      if (token !== this.importOperation) {
        this.controller.notify("CLI の会話を引き継ぎました");
        return;
      }
      const result = this.importStep("success");
      if (result === "navigate") await this.navigate(conversationId);
      if (result === "notifySuccess") this.controller.notify("CLI の会話を引き継ぎました");
    } catch (error) {
      if (token !== this.importOperation) {
        this.controller.notify(currentMessage(error), "error");
        return;
      }
      const details =
        error instanceof ConversationApiError && error.status === 409
          ? cliOpenConflictSchema.safeParse(error.details).data
          : undefined;
      const result = this.importStep(
        details?.reason === "workspace_required" ? "workspaceRequired" : "failure",
      );
      if (result === "chooseWorkspace") {
        this.set({ worktrees: [] });
        this.loadWorkspaces();
      }
      if (result === "showFailure") {
        const message = currentMessage(error);
        this.set({
          problem: message,
          retryAttempt:
            details?.reason === "fork_outcome_unknown"
              ? { id: details.attemptId, message }
              : undefined,
        });
      }
      if (result === "notifyFailure") this.controller.notify(currentMessage(error), "error");
    }
  }

  meta = (row: ResumeCandidate) =>
    row.source
      ? [
          sourceNames[row.source],
          row.status,
          formatElapsed(row.lastActivityAt!, { now: () => this.state.now }),
        ]
          .filter(Boolean)
          .join(" · ")
      : "";
  setPreviewView = (previewView: PreviewView) => this.set({ previewView });
  setPreviewTopLine = (topLine: number) => {
    this.state = { ...this.state, previewView: { ...this.state.previewView, topLine } };
  };
  private moveSelection(down: boolean) {
    const { candidates, selected } = this.state;
    const at = selected ? candidates.indexOf(selected) : -1;
    const index =
      at < 0
        ? down
          ? 0
          : candidates.length - 1
        : (at + (down ? 1 : -1) + candidates.length) % candidates.length;
    if (candidates[index]) this.selectCandidate(candidates[index]);
  }
  private receiveKey = (event: KeyboardEvent) => {
    handleFinderKey(event, {
      close: this.close,
      moveFocus: (backwards) => moveFinderFocus(this.dialog, backwards),
      move: (delta) => this.moveSelection(delta === 1),
      confirm: this.confirm,
      previewPane: () => this.previewPane,
      workspaceMode: this.state.importState === "workspace",
      blocked: this.state.importState === "pending",
      enterOnButton: (event) => event.target instanceof HTMLButtonElement,
      receiveIme: (event) => this.search?.receiveKey(event) ?? false,
      editKey: (event) => this.search?.editKey(event) ?? false,
    });
  };
}

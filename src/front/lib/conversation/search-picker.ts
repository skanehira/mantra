import type { ReactNode } from "react";
import { formatElapsed } from "../../../shared/inbox/elapsed";
import type { FeatureModal } from "../../buffer/controller";
import type { SplitDirection } from "../../buffer/window-layout";
import type { ImeBinding, ImeEditorHandle, ImeStatus } from "../../ime/input-ime";
import type { SearchResult } from "../lifecycle/api";
import { conversationStatus, conversationUrl } from "../lifecycle/rows";
import { ConversationApiError } from "./api";
import {
  initialSearch,
  isSearchRequest,
  stepSearch,
  type SearchEvent,
  type SearchSlot,
  type SearchState,
} from "./search-transition";
import { emptyPreviewView, type ConversationHistory, type PreviewView } from "./types";

export const searchQueryLimit = 200;
export const searchMessages = {
  empty: "検索する語を入れてください",
  tooLong: "検索する語は 200 文字までです",
  noResults: "一致する会話はありません",
  searchFailed: "検索できませんでした",
  previewFailed: "会話の履歴を取得できませんでした",
  notFound: "会話が見つかりません",
  noEvents: "表示できる発言はありません",
  loading: "読み込み中",
  retry: "再試行",
} as const;
export type SearchListState = "idle" | "loading" | "ready" | "failed";
export type SearchView = {
  query: string;
  results: SearchResult[];
  selected: SearchResult | undefined;
  truncated: boolean;
  now: number;
  load: { search: SearchListState; preview: SearchListState; projects: SearchListState };
  preview: ConversationHistory | null;
  previewKey: number;
  previewView: PreviewView;
  previewProblem: string | null;
  projects: { id: string; name: string }[];
  ime: { status: ImeStatus; preedit: boolean };
};
export type SearchPickerApi = {
  search(
    query: string,
    signal?: AbortSignal,
  ): Promise<{ results: SearchResult[]; truncated: boolean }>;
  projects(): Promise<{ id: string; name: string }[]>;
  preview(id: string, signal?: AbortSignal): Promise<ConversationHistory>;
  toolResultContent(id: string, seq: number, signal?: AbortSignal): Promise<{ content: string }>;
};
export type SearchModalController = {
  openModal(modal: FeatureModal): boolean;
  closeModal(modal: FeatureModal, restore?: boolean): void;
  subscribe(listener: () => void): () => void;
  snapshot(): { modal: FeatureModal | null };
  navigate(url: string): void | Promise<void>;
  notify(message: string, kind?: "error" | "info"): void;
};
type SearchClock = {
  now(): number;
  schedule(callback: () => void, ms: number): () => void;
};

export function searchTitleText(row: Pick<SearchResult, "kind" | "title">): string {
  return (row.kind === "thread" ? "スレッド: " : "") + row.title;
}

export function searchHeading(state: Pick<SearchView, "query" | "results" | "truncated">): string {
  return `「${state.query.trim()}」を含む会話   ${state.results.length} 件${state.truncated ? " (100 件まで)" : ""}`;
}

export function searchEmptyMessage(
  state: Pick<SearchView, "query" | "results" | "load">,
): string | null {
  if (state.query.trim() === "") return searchMessages.empty;
  if (Array.from(state.query).length > searchQueryLimit) return searchMessages.tooLong;
  if (state.load.search === "ready" && state.results.length === 0) return searchMessages.noResults;
  return null;
}

export class SearchPicker {
  readonly modal: FeatureModal;
  private readonly controller: SearchModalController;
  private readonly api: SearchPickerApi;
  private readonly clock: SearchClock;
  private readonly keyHandler?: (picker: SearchPicker, event: KeyboardEvent) => void;
  private readonly onClosed?: () => void;
  private readonly openSplit?: (direction: SplitDirection, id: string) => void | Promise<void>;
  private machine: SearchState = initialSearch;
  private readonly watches = new Set<() => void>();
  private readonly requests = new Map<SearchSlot, AbortController>();
  private timer: (() => void) | null = null;
  private stop: (() => void) | undefined;
  private nextRequest = 0;
  private projectsToken = 0;
  private composing = false;
  private state: SearchView;
  readonly ime: ImeBinding | undefined;
  search: ImeEditorHandle | null = null;
  previewPane: HTMLDivElement | null = null;
  dialog: HTMLElement | null = null;

  constructor(
    controller: SearchModalController,
    api: SearchPickerApi,
    clock: SearchClock,
    view: (picker: SearchPicker) => ReactNode,
    options: {
      keyHandler?: (picker: SearchPicker, event: KeyboardEvent) => void;
      onClosed?: () => void;
      openSplit?: (direction: SplitDirection, id: string) => void | Promise<void>;
      ime?: ImeBinding;
    } = {},
  ) {
    this.controller = controller;
    this.api = api;
    this.clock = clock;
    this.keyHandler = options.keyHandler;
    this.onClosed = options.onClosed;
    this.openSplit = options.openSplit;
    this.ime = options.ime;
    this.state = {
      query: "",
      results: [],
      selected: undefined,
      truncated: false,
      now: clock.now(),
      load: { search: "idle", preview: "idle", projects: "idle" },
      preview: null,
      previewKey: 0,
      previewView: emptyPreviewView(),
      previewProblem: null,
      projects: [],
      ime: { status: "off", preedit: false },
    };
    this.modal = {
      content: view(this),
      receiveKey: (event) => this.keyHandler?.(this, event),
    };
  }

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.watches.add(listener);
    return () => {
      this.watches.delete(listener);
    };
  };
  private set(patch: Partial<SearchView>) {
    this.state = { ...this.state, ...patch };
    this.watches.forEach((listener) => listener());
  }
  setImeState = (next: { status: ImeStatus; preedit: boolean }) => {
    if (this.state.ime.status === next.status && this.state.ime.preedit === next.preedit) return;
    this.set({ ime: next });
  };
  private step(event: SearchEvent) {
    const { state, effects } = stepSearch(this.machine, event);
    this.machine = state;
    if (effects.includes("abort")) this.abortAll();
    return effects;
  }
  private cancelTimer() {
    this.timer?.();
    this.timer = null;
  }
  private abortAll() {
    this.cancelTimer();
    this.requests.forEach((request) => request.abort());
    this.requests.clear();
  }
  open(query = "") {
    if (this.machine.phase === "open") {
      this.step({ kind: "reopen" });
      return true;
    }
    const reset = this.machine.phase !== "previous" || query.trim() !== "";
    if (!this.controller.openModal(this.modal)) return false;
    this.stop = this.controller.subscribe(() => {
      if (this.controller.snapshot().modal !== this.modal) this.dismiss("navigate");
    });
    if (reset)
      this.set({
        query,
        results: [],
        selected: undefined,
        truncated: false,
        now: this.clock.now(),
        load: { search: "idle", preview: "idle", projects: "idle" },
        preview: null,
        previewKey: this.state.previewKey + 1,
        previewView: emptyPreviewView(),
        previewProblem: null,
        projects: [],
      });
    const effects = this.step({ kind: "open", query });
    if (reset) this.fetchProjects();
    if (effects.includes("startSearch")) this.beginQuery(this.state.query, true);
    if (effects.includes("restoreState")) this.reloadLoading();
    return true;
  }
  reopen = () => {
    this.step({ kind: "reopen" });
  };
  close = () => this.dismiss("close");
  backdrop = () => this.dismiss("close");
  private dismiss(reason: "close" | "navigate") {
    if (this.machine.phase !== "open") return;
    this.cancelTimer();
    this.abortAll();
    this.stop?.();
    this.stop = undefined;
    const effects = this.step({ kind: reason === "navigate" ? "navigate" : "close" });
    if (effects.includes("restore")) this.controller.closeModal(this.modal);
    this.onClosed?.();
  }
  private fetchProjects() {
    const token = ++this.projectsToken;
    this.set({ load: { ...this.state.load, projects: "loading" } });
    void this.api.projects().then(
      (projects) => {
        if (token !== this.projectsToken || this.machine.phase !== "open") return;
        this.set({
          projects: projects.map(({ id, name }) => ({ id, name })),
          load: { ...this.state.load, projects: "ready" },
        });
      },
      () => {
        if (token !== this.projectsToken || this.machine.phase !== "open") return;
        this.set({ load: { ...this.state.load, projects: "failed" } });
      },
    );
  }
  private reloadLoading() {
    const { load, selected, query } = this.state;
    if (load.search === "loading" && query.trim() !== "") this.beginQuery(query, true);
    else if (load.preview === "loading" && selected) this.loadPreview(selected);
    if (load.projects === "loading") this.fetchProjects();
  }
  private beginQuery(query: string, immediate: boolean) {
    this.cancelTimer();
    this.requests.forEach((request) => request.abort());
    this.requests.clear();
    const id = ++this.nextRequest;
    this.step({ kind: "request", slot: "search", id, query });
    const valid = query.trim() !== "" && Array.from(query).length <= searchQueryLimit;
    this.set({
      query,
      results: [],
      selected: undefined,
      truncated: false,
      preview: null,
      previewKey: this.state.previewKey + 1,
      previewView: emptyPreviewView(),
      previewProblem: null,
      load: {
        ...this.state.load,
        search: valid && !this.composing ? "loading" : "idle",
        preview: "idle",
      },
    });
    if (!valid || this.composing) return;
    const run = () => {
      void this.fetchSearch(query, id);
    };
    if (immediate) run();
    else
      this.timer = this.clock.schedule(() => {
        this.timer = null;
        run();
      }, 150);
  }
  private async fetchSearch(query: string, id: number) {
    const request = new AbortController();
    this.requests.set("search", request);
    try {
      const data = await this.api.search(query, request.signal);
      if (request.signal.aborted || !isSearchRequest(this.machine, "search", id)) return;
      if (!this.step({ kind: "response", slot: "search", id }).includes("accept")) return;
      const selected = data.results[0];
      this.set({
        results: data.results,
        truncated: data.truncated,
        selected,
        now: this.clock.now(),
        load: { ...this.state.load, search: "ready" },
      });
      if (selected) this.loadPreview(selected);
      else
        this.set({
          preview: null,
          previewView: emptyPreviewView(),
          previewProblem: null,
          load: { ...this.state.load, preview: "idle" },
        });
    } catch {
      if (request.signal.aborted || !isSearchRequest(this.machine, "search", id)) return;
      if (!this.step({ kind: "failure", slot: "search", id }).includes("showFailure")) return;
      this.set({ load: { ...this.state.load, search: "failed" } });
    } finally {
      if (this.requests.get("search") === request) this.requests.delete("search");
    }
  }
  private loadPreview(candidate: SearchResult) {
    this.requests.get("preview")?.abort();
    this.requests.delete("preview");
    const id = ++this.nextRequest;
    this.step({ kind: "request", slot: "preview", id });
    this.set({
      preview: null,
      previewKey: this.state.previewKey + 1,
      previewView: emptyPreviewView(),
      previewProblem: null,
      load: { ...this.state.load, preview: "loading" },
    });
    const request = new AbortController();
    this.requests.set("preview", request);
    void this.api
      .preview(candidate.id, request.signal)
      .then(
        (preview) => {
          if (request.signal.aborted || !isSearchRequest(this.machine, "preview", id)) return;
          if (this.step({ kind: "response", slot: "preview", id }).includes("accept"))
            this.set({ preview, load: { ...this.state.load, preview: "ready" } });
        },
        (error: unknown) => {
          if (request.signal.aborted || !isSearchRequest(this.machine, "preview", id)) return;
          if (!this.step({ kind: "failure", slot: "preview", id }).includes("showFailure")) return;
          if (error instanceof ConversationApiError && error.status === 404) {
            const results = this.state.results.filter((row) => row.id !== candidate.id);
            this.set({
              results,
              selected: undefined,
              preview: null,
              previewView: emptyPreviewView(),
              previewProblem: searchMessages.notFound,
              load: { ...this.state.load, preview: "ready" },
            });
          } else this.set({ load: { ...this.state.load, preview: "failed" } });
        },
      )
      .finally(() => {
        if (this.requests.get("preview") === request) this.requests.delete("preview");
      });
  }
  input = (query: string) => {
    this.beginQuery(query, false);
  };
  composeStart = () => {
    this.composing = true;
  };
  composeEnd = (query: string) => {
    this.composing = false;
    this.beginQuery(query, false);
  };
  private selectCandidate(candidate: SearchResult) {
    this.search?.focus();
    if (candidate === this.state.selected) return;
    this.set({ selected: candidate, previewProblem: null });
    this.loadPreview(candidate);
  }
  pick = (candidate: SearchResult) => {
    this.search?.cancel();
    this.selectCandidate(candidate);
  };
  move = (delta: 1 | -1) => {
    const { results, selected } = this.state;
    if (!results.length) return;
    const at = selected ? results.indexOf(selected) : -1;
    const index =
      at < 0
        ? delta > 0
          ? 0
          : results.length - 1
        : (at + delta + results.length) % results.length;
    const next = results[index];
    if (next) this.selectCandidate(next);
  };
  confirm = () => {
    const candidate = this.state.selected;
    if (!candidate) return;
    const url =
      candidate.kind === "thread"
        ? conversationUrl(candidate.parentId, candidate.id)
        : conversationUrl(candidate.id);
    this.cancelTimer();
    this.abortAll();
    this.stop?.();
    this.stop = undefined;
    this.step({ kind: "navigate" });
    this.controller.closeModal(this.modal, false);
    this.onClosed?.();
    void this.controller.navigate(url);
  };
  split = (direction: SplitDirection, candidate = this.state.selected) => {
    if (!candidate || candidate.kind === "thread") return;
    this.close();
    void this.openSplit?.(direction, candidate.id);
  };
  setPreviewView = (previewView: PreviewView) => this.set({ previewView });
  setPreviewTopLine = (topLine: number) => {
    this.state = { ...this.state, previewView: { ...this.state.previewView, topLine } };
  };
  retrySearch = () => {
    const query = this.state.query;
    if (query.trim() !== "" && Array.from(query).length <= searchQueryLimit)
      this.beginQuery(query, true);
  };
  retryPreview = () => {
    if (this.state.selected) this.loadPreview(this.state.selected);
  };
  meta = (row: SearchResult) => {
    const project =
      this.state.projects.find((item) => item.id === row.projectId)?.name ?? row.projectId;
    return [
      conversationStatus(row, row.kind),
      project,
      formatElapsed(row.lastActivityAt, { now: () => this.state.now }),
    ]
      .filter(Boolean)
      .join(" · ");
  };
  toolResultContent = (id: string, seq: number, signal?: AbortSignal) =>
    this.api.toolResultContent(id, seq, signal);
  notifyError = (message: string) => this.controller.notify(message, "error");
}

export function searchTerms(query: string): string[] {
  return query.trim().split(/\s+/).filter(Boolean);
}

const asciiLower = (value: string) => value.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

export type MatchRange = { from: number; to: number };
export type HighlightPart = { text: string; match: boolean };

export function matchRanges(text: string, terms: readonly string[]): MatchRange[] {
  const lowered = asciiLower(text);
  const found: MatchRange[] = [];
  for (const term of terms) {
    const needle = asciiLower(term);
    if (!needle) continue;
    let at = lowered.indexOf(needle);
    while (at >= 0) {
      found.push({ from: at, to: at + needle.length });
      at = lowered.indexOf(needle, at + 1);
    }
  }
  found.sort((left, right) => left.from - right.from || left.to - right.to);
  const merged: MatchRange[] = [];
  for (const range of found) {
    const last = merged.at(-1);
    if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
    else merged.push({ ...range });
  }
  return merged;
}

export function hasMatch(text: string, terms: readonly string[]): boolean {
  return matchRanges(text, terms).length > 0;
}

export function highlightParts(text: string, terms: readonly string[]): HighlightPart[] {
  const ranges = matchRanges(text, terms);
  if (ranges.length === 0) return text === "" ? [] : [{ text, match: false }];
  const parts: HighlightPart[] = [];
  let at = 0;
  for (const range of ranges) {
    if (range.from > at) parts.push({ text: text.slice(at, range.from), match: false });
    parts.push({ text: text.slice(range.from, range.to), match: true });
    at = range.to;
  }
  if (at < text.length) parts.push({ text: text.slice(at), match: false });
  return parts;
}

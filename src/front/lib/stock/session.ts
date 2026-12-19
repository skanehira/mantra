import { mergePromptImages } from "../conversation/draft-sync";
import { firstKeys } from "../../buffer/hints";
import type { KeymapEntry } from "../../buffer/keymap/registry";
import type { PastedImage } from "../../buffer/controller";
import { conversationImageUrl } from "../conversation/lines";
import { destinationName, type Agent, type ApiProvider } from "../../../shared/agent";
import { staleAgentMessage } from "../../../shared/conversation/agent-switch";
import { ConversationApiError } from "../conversation/api";
import {
  expiredStockSendMessage,
  unresolvedStockSendMessage,
  type Quote,
  type StockItem,
  type StockSendInput,
  type Thread,
} from "../../../shared/stock";
import type { ServerMessage } from "../../../shared/ws";
import type { ConversationCompletion } from "../conversation/completion";
import type { LineInfo } from "../../buffer/line";
import type { BufferMarks } from "../../buffer/marks";
import type { StockApi } from "./api";
import { stockMarks, type StockMark } from "./marks";
import type { QuoteSource } from "./quote";

type StockKind = StockItem["kind"];
type ChangeArea = "stock" | "threads";
type Destination = {
  projectId?: string;
  agent?: Agent;
  apiProvider?: ApiProvider | null;
  agentRevision?: number;
};
export type QuoteSources = (lines: readonly LineInfo[]) => QuoteSource | readonly QuoteSource[];
type State = {
  items: StockItem[];
  destination?: Destination;
  threads: Thread[];
  draft?: { quote: Quote; token: object; newPromptId?: number };
  placement?: { id: string };
  loaded: { stock: boolean; threads: boolean };
  errors: { stock?: string; threads?: string };
  failedThreadsLoad?: number;
};
const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "ストックとスレッドを読み込めませんでした";

export const label = (kind: StockKind) => (kind === "question" ? "質問" : "指示");

export type StockPrompt = {
  shell?: import("../../buffer/prompt-shell").ShellSpec;
  label: string;
  target: string;
  verb: string;
  initialText?: string;
  quote: string[];
  completion?: ReturnType<ConversationCompletion["spec"]>;
  discardOnClose: boolean;
  allowEmpty: boolean;
  images?: number;
  pastedImages?: PastedImage[];
  removeImage?(id: string): void;
  clearImages?(): void;
  paste?(files: File[]): void;
  stock?: boolean;
  submit(text: string): Promise<void | boolean>;
  close(this: void, text: string): void;
};
export type StockHost = {
  entries?(): KeymapEntry[];
  openPrompt(spec: StockPrompt): void;
  closePrompt?(): void;
  hasPromptShell?(): boolean;
  focus?(side: "prompt"): void;
  patchPrompt?(patch: Partial<StockPrompt>): void;
  syncPromptSource?(previous: string, next: string): void;
  snapshot(): { promptId: number; prompt: unknown };
  promptText(): string;
  notify(message: string, kind?: "error" | "info"): void;
};
export type StockUpload = (file: File) => Promise<{ image: { id: string } }>;
const allowedImageTypes = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const maxImageBytes = 5 * 1024 * 1024;
const maxImages = 20;
type StockDraft = {
  text?: string;
  images: string[];
  uploads: Map<string, Promise<void>>;
  uploadSequence: number;
  promptId?: number;
  uploadError?: string;
};

export class StockSession {
  private state: State = {
    items: [],
    threads: [],
    loaded: { stock: false, threads: false },
    errors: {},
  };
  private readonly listeners = new Set<() => void>();
  private stockRevision = 0;
  private threadsRevision = 0;
  private readonly expiredSends = new Set<StockSendInput>();
  private reloadBeforeSend: string | undefined;
  private readonly sends = new Map<
    StockSendInput["kinds"],
    {
      input: StockSendInput;
      selection: Set<string>;
      needsReconciliation?: true;
    }
  >();

  readonly id: string;
  readonly api: StockApi;
  private readonly controller: StockHost;
  private readonly requestId: () => string;
  private readonly completion?: ConversationCompletion;

  private readonly agent?: {
    current(): Destination | null | undefined;
    sync(error: unknown): Promise<unknown> | undefined;
  };
  private readonly sending?: () => (threadIds: string[]) => void;
  private readonly upload?: StockUpload;
  private syncEditing?: (items: StockItem[]) => void;
  private newDraft?: StockDraft;

  constructor(
    id: string,
    api: StockApi,
    controller: StockHost,
    requestId: () => string,
    completion?: ConversationCompletion,
    agent?: StockSession["agent"],
    sending?: StockSession["sending"],
    upload?: StockUpload,
  ) {
    this.id = id;
    this.api = api;
    this.controller = controller;
    this.requestId = requestId;
    this.completion = completion;
    this.agent = agent;
    this.sending = sending;
    this.upload = upload;
  }

  snapshot = () => this.state;
  threadLoads = () => this.threadsRevision;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private publish(fields: Partial<State>) {
    this.state = { ...this.state, ...fields };
    this.listeners.forEach((listener) => listener());
  }

  async load(area?: ChangeArea): Promise<void> {
    await Promise.all([
      ...(area !== "threads" ? [this.loadItems()] : []),
      ...(area !== "stock" ? [this.loadThreads()] : []),
    ]);
  }

  private async loadItems() {
    const revision = ++this.stockRevision;
    try {
      const items = await this.api.list(this.id);
      if (revision === this.stockRevision) {
        for (const [kind, pending] of this.sends)
          if (this.expiredSends.has(pending.input)) this.sends.delete(kind);
        this.expiredSends.clear();
        this.reloadBeforeSend = undefined;
        this.syncEditing?.(items);
        this.publish({
          items,
          loaded: { ...this.state.loaded, stock: true },
          errors: { ...this.state.errors, stock: undefined },
        });
      }
    } catch (error) {
      if (revision === this.stockRevision)
        this.publish({ errors: { ...this.state.errors, stock: errorMessage(error) } });
    }
  }

  private async loadThreads() {
    const revision = ++this.threadsRevision;
    try {
      const threads = await this.api.threads(this.id);
      if (revision === this.threadsRevision)
        this.publish({
          threads,
          loaded: { ...this.state.loaded, threads: true },
          errors: { ...this.state.errors, threads: undefined },
        });
    } catch (error) {
      if (revision === this.threadsRevision)
        this.publish({
          errors: { ...this.state.errors, threads: errorMessage(error) },
          failedThreadsLoad: revision,
        });
    }
  }

  receive(message?: ServerMessage) {
    if (!message || message.type === "resync") void this.load();
    else if (message.type === "changed") {
      const parts = message.payload.parts;
      if (!parts || parts.includes("stock")) void this.load("stock");
      if (!parts || parts.includes("threads")) {
        void this.load("threads");
        if (parts && !parts.includes("stock")) void this.load("stock");
      }
    }
  }

  setPlacement(id: string) {
    this.publish({ placement: { id } });
  }

  marks(source: QuoteSources, lines: readonly LineInfo[]): ReadonlyMap<number, StockMark> {
    if (this.state.items.length === 0 && !this.state.draft) return new Map();
    const value = source(lines);
    const sources = "kind" in value ? [value] : value;
    return new Map(
      sources.flatMap((entry) => [...stockMarks(entry, this.state.items, this.state.draft?.quote)]),
    );
  }

  bufferMarks(source: QuoteSources): BufferMarks {
    return {
      read: (lines) =>
        new Map([...this.marks(source, lines)].map(([index, mark]) => [index, mark.symbol])),
      snapshot: () => this.state,
      subscribe: this.subscribe,
    };
  }

  private adopt(item: StockItem) {
    this.stockRevision++;
    const items = this.state.items.filter(({ id }) => id !== item.id);
    if (item.state !== "cancelled") items.push(item);
    items.sort((a, b) => a.id.localeCompare(b.id));
    this.publish({ items });
    void this.load("stock");
  }

  compose(
    kind: StockKind,
    title: string,
    quote: Quote,
    original?: StockItem,
    projectId = this.agent?.current()?.projectId,
  ) {
    if (this.controller.hasPromptShell?.()) return this.controller.focus?.("prompt");
    const current = this.controller.snapshot();
    if (!original && current.prompt && current.promptId === this.state.draft?.newPromptId)
      this.controller.closePrompt?.();
    const token = {};
    let editing = original;
    let unavailable: string | undefined;
    let pending = false;
    const name = label(kind);
    const draft: StockDraft = (original ? undefined : this.newDraft) ?? {
      text: original?.text,
      images: [...(original?.images ?? [])],
      uploads: new Map(),
      uploadSequence: 0,
    };
    const { uploads } = draft;
    const clear = () => {
      if (this.syncEditing === syncEditing) this.syncEditing = undefined;
      if (this.state.draft?.token === token) this.publish({ draft: undefined });
    };
    const pastedImages = (): PastedImage[] =>
      draft.images.map((id) =>
        uploads.has(id)
          ? { id, url: "", loading: true }
          : { id, url: conversationImageUrl(this.id, id) },
      );
    const visible = () => {
      const current = this.controller.snapshot();
      return !!current.prompt && current.promptId === draft.promptId;
    };
    const sync = () => {
      if (!visible()) return;
      this.controller.patchPrompt?.({
        images: draft.images.length,
        pastedImages: pastedImages(),
      });
    };
    const syncEditing = (items: StockItem[]) => {
      if (!editing || !visible() || !this.controller.syncPromptSource) return;
      const item = items.find((item) => item.id === editing?.id);
      if (!item || item.state !== "stocked") {
        unavailable =
          item?.state === "sent"
            ? `この${name}はすでに送っています`
            : `この${name}はストックから削除されました`;
        this.controller.patchPrompt?.({ shell: undefined });
        this.controller.notify(unavailable, "error");
        this.syncEditing = undefined;
        return;
      }
      this.controller.syncPromptSource(editing.text, item.text);
      const merged = mergePromptImages(editing.images, draft.images, item.images);
      if (JSON.stringify(draft.images) !== JSON.stringify(merged)) {
        draft.images = merged;
        sync();
      }
      editing = item;
    };
    const remove = (id: string) => {
      if (!draft.images.includes(id)) return;
      uploads.delete(id);
      draft.images = draft.images.filter((image) => image !== id);
      sync();
    };
    const paste = (files: File[]) => {
      for (const file of files) {
        if (!allowedImageTypes.includes(file.type) || file.size > maxImageBytes) {
          this.controller.notify("画像は PNG・JPEG・GIF・WebP、1 枚 5 MB までです", "error");
          return;
        }
        if (draft.images.length >= maxImages) {
          this.controller.notify("画像は 1 件に 20 枚までです", "error");
          return;
        }
        if (!this.upload) continue;
        const uploadId = `upload:${++draft.uploadSequence}`;
        const upload = this.upload(file)
          .then(({ image }) => {
            if (!uploads.delete(uploadId)) return;
            draft.images = draft.images.map((id) => (id === uploadId ? image.id : id));
            sync();
          })
          .catch((error: unknown) => {
            if (!uploads.has(uploadId)) return;
            remove(uploadId);
            if (visible()) this.controller.notify(errorMessage(error), "error");
            else draft.uploadError = errorMessage(error);
          });
        draft.images = [...draft.images, uploadId];
        uploads.set(uploadId, upload);
        sync();
      }
    };
    const saveOnClose = (text: string) => {
      if (pending || unavailable) return;
      if (editing) {
        if (text === editing.text) return;
        if (!text.trim() && editing.images.length === 0) return;
        const target = editing;
        const saving =
          text.trim() || target.images.length === 0
            ? this.api.edit(target.id, text)
            : this.api.edit(target.id, text, target.images);
        void saving
          .then((saved) => this.adopt(saved))
          .catch((error: unknown) => this.controller.notify(errorMessage(error), "error"));
        return;
      }
      draft.text = text;
      this.newDraft = text.trim() || draft.images.length ? draft : undefined;
    };
    this.controller.openPrompt({
      label: name,
      target: `会話: ${title}`,
      verb: "ストックする",
      ...(projectId
        ? {
            shell: { target: { projectId, conversationId: this.id, worktreeId: null }, max: 10000 },
          }
        : {}),
      initialText: draft.text,
      quote: quote.text.split("\n"),
      completion: this.completion?.spec(this.id),
      discardOnClose: false,
      allowEmpty: true,
      stock: true,
      images: draft.images.length,
      pastedImages: pastedImages(),
      removeImage: remove,
      clearImages: () => {
        uploads.clear();
        draft.images = [];
        sync();
      },
      paste,
      submit: async (text) => {
        if (pending) return false;
        pending = true;
        try {
          while (uploads.size) await Promise.allSettled(uploads.values());
          if (unavailable) throw new Error(unavailable);
          const { images } = draft;
          if (!text.trim() && images.length === 0)
            throw new Error("内容が空です。書いてからストックしてください");
          const imagesChanged =
            editing !== undefined && JSON.stringify(images) !== JSON.stringify(editing.images);
          const saved = editing
            ? imagesChanged
              ? await this.api.edit(editing.id, text, images)
              : await this.api.edit(editing.id, text)
            : await this.api.add(this.id, {
                kind,
                text,
                quote,
                ...(images.length ? { images: [...images] } : {}),
              });
          editing = saved;
          this.adopt(saved);
          if (visible() && this.controller.promptText() === text) clear();
        } finally {
          pending = false;
        }
      },
      close: (text) => {
        clear();
        saveOnClose(text);
      },
    });
    draft.promptId = this.controller.snapshot().promptId;
    if (!original) this.newDraft = undefined;
    if (draft.uploadError) {
      this.controller.notify(draft.uploadError, "error");
      draft.uploadError = undefined;
    }
    if (original && this.controller.syncPromptSource) this.syncEditing = syncEditing;
    if (!original?.stale)
      this.publish({ draft: { token, quote, newPromptId: original ? undefined : draft.promptId } });
  }

  async withdraw(item: StockItem) {
    this.adopt(await this.api.cancel(item.id));
  }

  async cancel(item: StockItem) {
    await this.withdraw(item);
    const undo = this.controller.entries
      ? firstKeys(this.controller.entries(), "normal", "item.undo")
      : "u";
    this.controller.notify(
      `${label(item.kind)}を削除しました。` + (undo ? `${undo} で戻せます` : ""),
    );
  }

  async restore(id: string) {
    this.adopt(await this.api.restore(id));
  }

  adoptDestination({ agent, apiProvider, agentRevision }: Destination) {
    const previous = this.state.destination;
    if ((agentRevision ?? 0) < (previous?.agentRevision ?? 0)) return;
    if (
      previous &&
      previous.agent === agent &&
      previous.apiProvider === apiProvider &&
      previous.agentRevision === agentRevision
    )
      return;
    this.publish({ destination: { agent, apiProvider, agentRevision } });
  }

  async send(
    kinds: StockSendInput["kinds"],
    displayed = this.state.destination ?? this.agent?.current(),
  ) {
    const reloadReason = this.reloadBeforeSend;
    if (reloadReason) {
      await this.load("stock");
      throw new Error(reloadReason);
    }
    const selection = this.state.items
      .filter(
        (item) =>
          item.state === "stocked" &&
          (kinds === "all" ||
            (kinds === "questions" ? item.kind === "question" : item.kind === "instruction")),
      )
      .map(({ id, text }) => JSON.stringify([id, text]));
    let pending = this.sends.get(kinds);
    if (
      !pending ||
      (!pending.needsReconciliation && !selection.every((item) => pending!.selection.has(item)))
    ) {
      const expectedAgentRevision = displayed?.agentRevision;
      pending = {
        input: {
          kinds,
          clientRequestId: this.requestId(),
          ...(expectedAgentRevision === undefined ? {} : { expectedAgentRevision }),
        },
        selection: new Set(selection),
      };
      this.sends.set(kinds, pending);
    }
    const forget = () => {
      if (this.sends.get(kinds) === pending) this.sends.delete(kinds);
    };
    const sent = this.sending?.();
    const result = await this.api.send(this.id, pending.input).catch(async (error: unknown) => {
      if (
        error instanceof ConversationApiError &&
        error.code === "internal" &&
        (error.message === expiredStockSendMessage || error.message === unresolvedStockSendMessage)
      ) {
        this.reloadBeforeSend = error.message;
        if (error.message === expiredStockSendMessage) this.expiredSends.add(pending.input);
        else pending.needsReconciliation = true;
        await this.load();
      } else if (
        error instanceof ConversationApiError &&
        (error.status < 500 || error.code === "worktree_failed")
      ) {
        forget();
        if (error.status === 409 && error.message === staleAgentMessage) {
          await this.agent?.sync(error);
          const refreshed = this.agent?.current();
          if (refreshed) this.adoptDestination(refreshed);
          const current = this.state.destination;
          const updated =
            (current?.agentRevision ?? 0) > (pending.input.expectedAgentRevision ?? 0);
          if (updated && current?.agent)
            throw new Error(
              `${error.message} 現在の送り先は ${destinationName(current.agent, current.apiProvider)} です。`,
            );
        }
      }
      throw error;
    });
    forget();
    const threads = result.questions.flatMap((question) =>
      question.ok ? [question.threadId] : [],
    );
    sent?.(threads);
    await this.load();
    const missing = result.questions.flatMap((question) =>
      !question.ok && question.error.code === "missing_image" ? [question] : [],
    );
    const failedInstructions = result.failedInstructions ?? [];
    const missingParts = [
      ...(missing.length ? [`質問 ${missing.length} 件`] : []),
      ...(failedInstructions.length ? [`指示 ${failedInstructions.length} 件`] : []),
    ];
    if (missingParts.length)
      this.controller.notify(
        `画像が見つからないため、${missingParts.join("・")}を送れませんでした。画像を添付し直して、もう一度送ってください`,
        "error",
      );
    const failed = result.questions.flatMap((question) =>
      !question.ok && question.error.code !== "missing_image" ? [question] : [],
    );
    const delivered = threads.length + result.instructions.count;
    if (failed.length) {
      const reasons = [...new Set(failed.map(({ error }) => error.message))].join("、");
      this.controller.notify(
        `質問 ${failed.length} 件はスレッドを始められませんでした。ストックに残しています: ${reasons}`,
        "error",
      );
    }
    if (!delivered && !failed.length && !missingParts.length)
      this.controller.notify(
        kinds === "questions"
          ? "送る質問がありません"
          : kinds === "instructions"
            ? "送る指示がありません"
            : "この会話のストックはありません",
      );
  }

  finished(item?: StockItem) {
    if (item) this.adopt(item);
    void this.load();
  }
}

import { z } from "zod";
import { err, ok, type Result } from "neverthrow";
import {
  modelIdSchema,
  ollamaDefaultModel,
  ollamaDefaultModelLabel,
  type ModelInfo,
} from "../../../../shared/agent";

export const ollamaCatalogUrl = "https://ollama.com/api/tags";
export const ollamaCatalogTimeoutMs = 8_000;
export const ollamaCatalogCacheMs = 60_000;

const catalogSchema = z.looseObject({
  models: z.array(
    z.looseObject({
      model: z.string(),
      capabilities: z.array(z.string()).optional(),
    }),
  ),
});

export type OllamaCatalogRow = { id: string; isDefault: boolean };

export function parseOllamaCatalog(
  value: unknown,
): Result<OllamaCatalogRow[], { message: string }> {
  const parsed = catalogSchema.safeParse(value);
  if (!parsed.success) return err({ message: "Ollama Cloud のモデルの一覧を読めませんでした。" });
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const model of parsed.data.models) {
    const id = model.model;
    if (!model.capabilities?.includes("tools")) continue;
    if (!modelIdSchema.safeParse(id).success) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  const rows = ids.map((id) => ({ id, isDefault: id === ollamaDefaultModel }));
  rows.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  return ok(rows);
}

export function ollamaModelInfo(rows: readonly OllamaCatalogRow[]): ModelInfo[] {
  return rows.map(({ id, isDefault }) => ({
    id,
    displayName: isDefault ? ollamaDefaultModelLabel : id,
    isDefault,
    apiProvider: "ollama-cloud" as const,
  }));
}

type OllamaDeps = {
  apiKey(): string | null;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
};

export class OllamaCloud {
  private cache: { models: ModelInfo[]; expiresAt: number } | undefined;
  private pending: Promise<Result<ModelInfo[], { message: string }>> | undefined;
  private deps: OllamaDeps;

  constructor(deps: OllamaDeps) {
    this.deps = deps;
  }

  hasKey(): boolean {
    const key = this.deps.apiKey();
    return typeof key === "string" && key.trim() !== "";
  }

  apiKey(): string | null {
    return this.hasKey() ? this.deps.apiKey() : null;
  }

  async models(): Promise<Result<ModelInfo[], { message: string }>> {
    if (!this.hasKey()) return ok([]);
    const now = this.deps.now?.() ?? Date.now();
    if (this.cache && this.cache.expiresAt > now) return ok(this.cache.models);
    this.pending ??= this.load().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }

  private async load(): Promise<Result<ModelInfo[], { message: string }>> {
    const fetchImpl = this.deps.fetch ?? fetch;
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error("timeout")),
      this.deps.timeoutMs ?? ollamaCatalogTimeoutMs,
    );
    try {
      const response = await fetchImpl(ollamaCatalogUrl, { signal: controller.signal });
      if (!response.ok)
        return err({ message: "Ollama Cloud のモデルの一覧を取得できませんでした。" });
      const body: unknown = await response.json().catch(() => undefined);
      const parsed = parseOllamaCatalog(body);
      if (parsed.isErr()) return err(parsed.error);
      const models = ollamaModelInfo(parsed.value);
      const now = this.deps.now?.() ?? Date.now();
      this.cache = { models, expiresAt: now + ollamaCatalogCacheMs };
      return ok(models);
    } catch {
      return err({ message: "Ollama Cloud のモデルの一覧を取得できませんでした。" });
    } finally {
      clearTimeout(timer);
    }
  }
}

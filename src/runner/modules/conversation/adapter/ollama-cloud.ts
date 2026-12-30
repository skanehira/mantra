import { z } from "zod";
import type { MonthlyWindow } from "../../../../shared/status-line";
import type { UsageWindowsAnswer, UsageWindowsError } from "../../../../shared/agent-port";
import type { Clock } from "../../../../shared/clock";
import { systemClock } from "./system-clock";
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
  clock?: Clock;
};

const cloudRequestTimeoutMs = 8_000;
const contextCacheMs = 60_000;
const percentScale = 10_000_000_000_000n;
const includedSchema = z.object({
  included: z.object({
    allowance_usd: z.number().positive(),
    balance_usd: z.number().nonnegative(),
    period: z.object({ from: z.iso.datetime(), until: z.iso.datetime() }),
  }),
});
const showSchema = z.object({
  model_info: z.looseObject({ "general.architecture": z.string().min(1) }),
});

function decimal(value: number) {
  const [digits, exponent = "0"] = value.toString().split("e");
  const [whole, fraction = ""] = digits!.split(".");
  return { units: BigInt(whole + fraction), exponent: Number(exponent) - fraction.length };
}

function usedPercent(allowance: number, balance: number): number {
  const a = decimal(allowance);
  const b = decimal(balance);
  const base = Math.min(a.exponent, b.exponent);
  const total = a.units * 10n ** BigInt(a.exponent - base);
  const remaining = b.units * 10n ** BigInt(b.exponent - base);
  const numerator = (total - remaining) * 100n;
  const whole = numerator / total;
  const fraction = ((numerator % total) * percentScale) / total;
  return Number(whole) + Number(fraction) / Number(percentScale);
}

export function monthlyUsage(body: unknown, now: number): MonthlyWindow | null {
  const result = includedSchema.safeParse(body);
  if (!result.success) return null;
  const { allowance_usd: allowance, balance_usd: balance, period } = result.data.included;
  const resetsAt = Date.parse(period.until);
  if (balance > allowance || now < Date.parse(period.from) || now >= resetsAt) return null;
  return { percent: usedPercent(allowance, balance), resetsAt };
}

type LimitResult = Result<number, UsageWindowsError>;

export class OllamaCloud {
  private limits = new Map<string, { limit: number; expiresAt: number }>();
  private loadingLimits = new Map<string, Promise<LimitResult>>();
  private clock: Clock;
  private cache: { models: ModelInfo[]; expiresAt: number } | undefined;
  private pending: Promise<Result<ModelInfo[], { message: string }>> | undefined;
  private deps: OllamaDeps;

  constructor(deps: OllamaDeps) {
    this.deps = deps;
    this.clock = deps.clock ?? systemClock;
  }

  hasKey(): boolean {
    const key = this.deps.apiKey();
    return typeof key === "string" && key.trim() !== "";
  }

  apiKey(): string | null {
    return this.hasKey() ? this.deps.apiKey() : null;
  }

  private now() {
    return this.deps.now?.() ?? this.clock.now();
  }

  private async request<T>(
    path: "show" | "balance",
    options: RequestInit,
    read: (body: unknown) => Result<T, UsageWindowsError>,
  ): Promise<Result<T, UsageWindowsError>> {
    const controller = new AbortController();
    const cancel = this.clock.setTimeout(
      () => controller.abort(),
      this.deps.timeoutMs ?? cloudRequestTimeoutMs,
    );
    try {
      const response = await (this.deps.fetch ?? fetch)(`https://ollama.com/api/${path}`, {
        ...options,
        signal: controller.signal,
        redirect: "error",
      });
      if (response.status === 401 || response.status === 403)
        return err({ message: "認証拒否", clearMonthly: true });
      if (response.status === 429) {
        const seconds = Number(response.headers.get("Retry-After"));
        return err({
          message: "取得制限",
          retryAfterMs: Number.isSafeInteger(seconds) && seconds > 0 ? seconds * 1000 : 0,
        });
      }
      if (!response.ok) return err({ message: "サーバーエラー" });
      const body: unknown = await response.json();
      return read(body);
    } catch (error) {
      if (controller.signal.aborted) return err({ message: "時間切れ" });
      if (error instanceof SyntaxError)
        return err({ message: "応答の形式が不正", clearMonthly: true });
      return err({ message: "通信失敗" });
    } finally {
      cancel();
    }
  }

  contextLimit(model: string): Promise<LimitResult> {
    const saved = this.limits.get(model);
    if (saved && saved.expiresAt > this.now()) return Promise.resolve(ok(saved.limit));
    const pending = this.loadingLimits.get(model);
    if (pending) return pending;
    const loading = this.request<number>(
      "show",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model }),
      },
      (body) => {
        const info = showSchema.safeParse(body).data?.model_info;
        const limit = info?.[`${info["general.architecture"]}.context_length`];
        if (typeof limit !== "number" || !Number.isInteger(limit) || limit <= 0)
          return err({ message: "モデル上限が不正" });
        this.limits.set(model, { limit, expiresAt: this.now() + contextCacheMs });
        return ok(limit);
      },
    ).finally(() => this.loadingLimits.delete(model));
    this.loadingLimits.set(model, loading);
    return loading;
  }

  async usageWindows(): Promise<Result<UsageWindowsAnswer, UsageWindowsError>> {
    const key = this.apiKey();
    if (!key) return ok({ available: false, fiveHour: null, sevenDay: null });
    return this.request<UsageWindowsAnswer>(
      "balance",
      { method: "GET", headers: { Authorization: `Bearer ${key}` } },
      (body) => {
        const monthly = monthlyUsage(body, this.now());
        return monthly
          ? ok({ available: true, fiveHour: null, sevenDay: null, monthly })
          : err({ message: "月枠なし、または値が不正", clearMonthly: true });
      },
    );
  }

  async models(): Promise<Result<ModelInfo[], { message: string }>> {
    if (!this.hasKey()) return ok([]);
    const now = this.now();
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
      const now = this.now();
      this.cache = { models, expiresAt: now + ollamaCatalogCacheMs };
      return ok(models);
    } catch {
      return err({ message: "Ollama Cloud のモデルの一覧を取得できませんでした。" });
    } finally {
      clearTimeout(timer);
    }
  }
}

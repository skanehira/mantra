import { err, ok, type Result } from "neverthrow";
import {
  fireworksDefaultModel,
  fireworksDefaultModelLabel,
  type ModelInfo,
} from "../../../../shared/agent";
import { fireworksEnvironment } from "../../../../shared/env";
import type { UsageWindowsAnswer, UsageWindowsError } from "../../../../shared/agent-port";
import type { Clock } from "../../../../shared/clock";
import { systemClock } from "./system-clock";

const verifyUrl = "https://api.fireworks.ai/verifyApiKey";
const accountsUrl = "https://api.fireworks.ai/v1/accounts";
const accountHeader = "x-fireworks-account-id";
const emailHeader = "x-fireworks-developer-email";
const usageTimeoutMs = 8_000;

type FireworksDeps = {
  apiKey(): string | null;
  fetch?: typeof fetch;
  clock?: Clock;
  timeoutMs?: number;
};

type Target = { account: string; user: string };

type Fetched =
  | { kind: "ok"; response: Response }
  | { kind: "no-plan" }
  | { kind: "error"; error: UsageWindowsError };

function headerValue(response: Response, name: string): string | null {
  const value = response.headers.get(name)?.trim();
  return value ? value : null;
}

function parseUser(value: unknown, account: string): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const users = (value as { users?: unknown }).users;
  if (!Array.isArray(users) || users.length !== 1) return null;
  const entry = users[0];
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const name = (entry as { name?: unknown }).name;
  if (typeof name !== "string") return null;
  const prefix = `accounts/${account}/users/`;
  if (!name.startsWith(prefix)) return null;
  const user = name.slice(prefix.length);
  return user !== "" && !user.includes("/") ? user : null;
}

function parseWindow(value: unknown): { percent: number; resetsAt: number } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { usedPercent, endTime } = value as { usedPercent?: unknown; endTime?: unknown };
  if (
    typeof usedPercent !== "number" ||
    !Number.isFinite(usedPercent) ||
    usedPercent < 0 ||
    typeof endTime !== "string"
  )
    return null;
  const resetsAt = Date.parse(endTime);
  return Number.isNaN(resetsAt) ? null : { percent: usedPercent, resetsAt };
}

export class Fireworks {
  private deps: FireworksDeps;
  private clock: Clock;
  private resolved: { key: string; account: string; user: string } | undefined;
  private pending: Promise<Result<UsageWindowsAnswer, UsageWindowsError>> | undefined;

  constructor(deps: FireworksDeps) {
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

  models(): ModelInfo[] {
    if (!this.hasKey()) return [];
    return [
      {
        id: fireworksDefaultModel,
        displayName: fireworksDefaultModelLabel,
        isDefault: true,
        apiProvider: "fireworks",
      },
    ];
  }

  environment(
    env: Readonly<Record<string, string | undefined>>,
    model: string,
  ): Record<string, string | undefined> | null {
    const key = this.apiKey();
    return key === null ? null : fireworksEnvironment(env, key, model);
  }

  usageWindows(): Promise<Result<UsageWindowsAnswer, UsageWindowsError>> {
    if (this.pending) return this.pending;
    const pending = this.queryUsage().finally(() => {
      if (this.pending === pending) this.pending = undefined;
    });
    this.pending = pending;
    return pending;
  }

  private statusOutcome(response: Response): Fetched {
    const status = response.status;
    if (status >= 200 && status < 300) return { kind: "ok", response };
    if (status === 401)
      return { kind: "error", error: { message: "認証拒否", clearWindows: true } };
    if (status === 408 || status === 429) {
      const seconds = Number(response.headers.get("Retry-After"));
      return {
        kind: "error",
        error: {
          message: status === 408 ? "要求の時間切れ" : "取得制限",
          retryAfterMs: Number.isSafeInteger(seconds) && seconds > 0 ? seconds * 1000 : 0,
        },
      };
    }
    if (status >= 300 && status < 400) return { kind: "error", error: { message: "リダイレクト" } };
    if (status >= 400 && status < 500) return { kind: "no-plan" };
    return { kind: "error", error: { message: "サーバーエラー" } };
  }

  private async fetchResponse(url: string, key: string, signal: AbortSignal): Promise<Fetched> {
    let response: Response;
    try {
      response = await (this.deps.fetch ?? fetch)(url, {
        method: "GET",
        headers: { Authorization: `Bearer ${key}` },
        redirect: "manual",
        signal,
      });
    } catch {
      return signal.aborted
        ? { kind: "error", error: { message: "時間切れ" } }
        : { kind: "error", error: { message: "通信失敗" } };
    }
    const outcome = this.statusOutcome(response);
    if (outcome.kind === "error" && response.status === 401) this.resolved = undefined;
    return outcome;
  }

  private async readJson(
    response: Response,
    signal: AbortSignal,
  ): Promise<Result<unknown, UsageWindowsError>> {
    try {
      return ok(await response.json());
    } catch {
      return signal.aborted
        ? err({ message: "時間切れ" })
        : err({ message: "応答の形式が不正", clearWindows: true });
    }
  }

  private async resolveTarget(
    key: string,
    signal: AbortSignal,
  ): Promise<Result<Target | null, UsageWindowsError>> {
    if (this.resolved?.key === key)
      return ok({ account: this.resolved.account, user: this.resolved.user });
    const verify = await this.fetchResponse(verifyUrl, key, signal);
    if (verify.kind === "error") return err(verify.error);
    if (verify.kind === "no-plan") return ok(null);
    const account = headerValue(verify.response, accountHeader);
    const email = headerValue(verify.response, emailHeader);
    if (account === null || email === null) return ok(null);
    const query = new URLSearchParams({ filter: `email="${email}"`, pageSize: "2" });
    const users = await this.fetchResponse(
      `${accountsUrl}/${encodeURIComponent(account)}/users?${query}`,
      key,
      signal,
    );
    if (users.kind === "error") return err(users.error);
    if (users.kind === "no-plan") return ok(null);
    const body = await this.readJson(users.response, signal);
    if (body.isErr()) return err(body.error);
    const user = parseUser(body.value, account);
    if (user === null) return ok(null);
    this.resolved = { key, account, user };
    return ok({ account, user });
  }

  private async queryUsage(): Promise<Result<UsageWindowsAnswer, UsageWindowsError>> {
    const key = this.apiKey();
    if (!key) return ok({ available: false, fiveHour: null, sevenDay: null });
    const controller = new AbortController();
    const cancel = this.clock.setTimeout(
      () => controller.abort(),
      this.deps.timeoutMs ?? usageTimeoutMs,
    );
    try {
      const target = await this.resolveTarget(key, controller.signal);
      if (target.isErr()) return err(target.error);
      if (target.value === null)
        return ok({ available: true, fiveHour: null, sevenDay: null, monthly: null });
      const { account, user } = target.value;
      const response = await this.fetchResponse(
        `${accountsUrl}/${encodeURIComponent(account)}/users/${encodeURIComponent(user)}/nexusPlanUsage`,
        key,
        controller.signal,
      );
      if (response.kind === "error") return err(response.error);
      if (response.kind === "no-plan")
        return ok({ available: true, fiveHour: null, sevenDay: null, monthly: null });
      const body = await this.readJson(response.response, controller.signal);
      if (body.isErr()) return err(body.error);
      const record =
        body.value && typeof body.value === "object" && !Array.isArray(body.value)
          ? (body.value as Record<string, unknown>)
          : {};
      return ok({
        available: true,
        fiveHour: parseWindow(record.rollingWindow),
        sevenDay: null,
        monthly: parseWindow(record.monthly),
      });
    } finally {
      cancel();
    }
  }
}

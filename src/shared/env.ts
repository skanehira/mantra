import { delimiter, dirname, isAbsolute, join, sep } from "node:path";
import { err, ok, type Result } from "neverthrow";
import { parseLogLevel } from "./log";

export type Directories = {
  data: string;
  state: string;
  runtime: string;
};

type Variables = Readonly<Record<string, string | undefined>>;

export type Environment = {
  directories: Directories;
  socket: string;
  port: number;
  agent: "fake" | "real";
  agentScript: string | null;
  ghScript: string | null;
  anthyDictionary: string | null;
  ollamaApiKey: string | null;
  fireworksApiKey: string | null;
  appRepository: string | null;
  logLevel: "debug" | "info" | "warn" | "error";
  production: boolean;
  fakeClock: boolean;
};

export function fakeClockEnabled(
  env: Variables,
  production = env.NODE_ENV === "production",
): boolean {
  return !production && env.MANTRA_FAKE_CLOCK === "1";
}

function baseDirectory(env: Variables, name: string): string | undefined {
  const value = env[name];
  return value && isAbsolute(value) ? value : undefined;
}

export function inboxClosedShown(env: Variables): number | undefined {
  const raw = env.MANTRA_INBOX_CLOSED_SHOWN;
  if (raw === undefined) return undefined;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

export function resolveDirectories(env: Variables, userHome: string): Directories {
  const state = join(
    baseDirectory(env, "XDG_STATE_HOME") ?? join(userHome, ".local", "state"),
    "mantra",
  );
  const runtime = baseDirectory(env, "XDG_RUNTIME_DIR");
  return {
    data: join(baseDirectory(env, "XDG_DATA_HOME") ?? join(userHome, ".local", "share"), "mantra"),
    state,
    runtime: runtime === undefined ? state : join(runtime, "mantra"),
  };
}

function runnerSocketIn(directories: Directories): string {
  return join(directories.runtime, "runner.sock");
}

export function readEnvironment(
  role: "server" | "runner",
  env: Variables,
  userHome: string,
  readable: (path: string) => boolean,
): Result<Environment, { message: string }> {
  const production = env.NODE_ENV === "production";
  const forbidden =
    role === "runner"
      ? [
          "MANTRA_AGENT",
          "MANTRA_AGENT_SCRIPT",
          "MANTRA_GH",
          "MANTRA_APP_REPOSITORY",
          "MANTRA_BUILD_OUT_DIR",
          "MANTRA_FAKE_CLOCK",
        ]
      : ["MANTRA_GH", "MANTRA_INBOX_CLOSED_SHOWN", "MANTRA_BUILD_OUT_DIR", "MANTRA_FAKE_CLOCK"];
  for (const key of forbidden) {
    if (production && env[key] !== undefined)
      return err({ message: `本番では ${key} を指定できません。` });
  }
  const directories = resolveDirectories(env, userHome);
  const socket = env.MANTRA_RUNNER_SOCKET ?? runnerSocketIn(directories);
  if (Buffer.byteLength(socket) > 103)
    return err({ message: "MANTRA_RUNNER_SOCKET は 103 バイト以内で指定してください。" });
  const portText = role === "server" ? (env.PORT ?? "4580") : "4580";
  const port = Number(portText);
  if (!/^\d+$/.test(portText) || port < 1 || port > 65535)
    return err({ message: "PORT は 1〜65535 の整数で指定してください。" });
  if (
    role === "runner" &&
    env.MANTRA_AGENT === "fake" &&
    (!env.MANTRA_AGENT_SCRIPT || !readable(env.MANTRA_AGENT_SCRIPT))
  ) {
    return err({
      message: "MANTRA_AGENT=fake には読み取り可能な MANTRA_AGENT_SCRIPT が必要です。",
    });
  }
  return ok({
    directories,
    socket,
    port,
    agent: env.MANTRA_AGENT === "fake" ? "fake" : "real",
    agentScript: env.MANTRA_AGENT_SCRIPT ?? null,
    ghScript: env.MANTRA_GH ?? null,
    anthyDictionary: env.MANTRA_ANTHY_DIC || null,
    ollamaApiKey: role === "runner" && env.OLLAMA_API_KEY ? env.OLLAMA_API_KEY : null,
    fireworksApiKey: role === "runner" && env.FIREWORKS_API_KEY ? env.FIREWORKS_API_KEY : null,
    appRepository: env.MANTRA_APP_REPOSITORY ?? null,
    logLevel: parseLogLevel(env.MANTRA_LOG_LEVEL),
    production,
    fakeClock: env.MANTRA_FAKE_CLOCK === "1",
  });
}

export function resolveRepositoryRoot(
  entryPath: string,
  argument: string | undefined,
): Result<string, { message: string }> {
  if (argument !== undefined && isAbsolute(argument)) return ok(argument);
  if (entryPath.split(sep).includes(".mantra-prod"))
    return err({
      message:
        "リポジトリのルートを求められません。起動の引数でリポジトリのルートを指定してください。",
    });
  return ok(dirname(dirname(dirname(entryPath))));
}

export type RunnerRoots = {
  appRoot: string;
  appBin: string;
  repository: string;
};

export function resolveRunnerRoots(
  entryPath: string,
  argv: readonly string[],
  appRepository: string | null,
): Result<RunnerRoots, { message: string }> {
  const argument =
    argv[2] === "runner" && argv[3] !== undefined && isAbsolute(argv[3]) ? argv[3] : undefined;
  return resolveRepositoryRoot(entryPath, argument).map((appRoot) => ({
    appRoot,
    appBin: join(appRoot, "node_modules", ".bin"),
    repository: appRepository ?? appRoot,
  }));
}

export function agentEnvironment(
  env: Variables,
  appBin: string | undefined,
): Record<string, string | undefined> {
  const {
    NODE_ENV: _node,
    PORT: _port,
    OLLAMA_API_KEY: _ollamaKey,
    FIREWORKS_API_KEY: _fireworksKey,
    MANTRA_BUILD_OUT_DIR: _buildOutDir,
    ...rest
  } = env;
  if (appBin === undefined || rest.PATH === undefined) return rest;
  return {
    ...rest,
    PATH: rest.PATH.split(delimiter)
      .filter((entry) => entry !== appBin)
      .join(delimiter),
  };
}

const inheritedForCloud = /^(?:ANTHROPIC_|CLAUDE_CODE_|CLAUDE_MODEL(?:_|$))/;
const cloudApiKeys = new Set(["OLLAMA_API_KEY", "FIREWORKS_API_KEY"]);

function cloudEnvironment(
  env: Variables,
  baseUrl: string,
  apiKey: string,
  model: string,
): Record<string, string | undefined> {
  const rest: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || cloudApiKeys.has(name) || inheritedForCloud.test(name)) continue;
    rest[name] = value;
  }
  return {
    ...rest,
    ANTHROPIC_BASE_URL: baseUrl,
    ANTHROPIC_AUTH_TOKEN: apiKey,
    ANTHROPIC_API_KEY: "",
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
    CLAUDE_CODE_NO_MODEL_FALLBACK: "1",
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    CLAUDE_CODE_SUBAGENT_MODEL: model,
    CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1",
  };
}

export function ollamaCloudEnvironment(
  env: Variables,
  apiKey: string,
  model: string,
): Record<string, string | undefined> {
  return cloudEnvironment(env, "https://ollama.com", apiKey, model);
}

export function fireworksEnvironment(
  env: Variables,
  apiKey: string,
  model: string,
): Record<string, string | undefined> {
  return {
    ...cloudEnvironment(env, "https://api.fireworks.ai/inference", apiKey, model),
    ENABLE_TOOL_SEARCH: "true",
  };
}

import { describe, expect, it } from "vite-plus/test";
import {
  agentEnvironment,
  fireworksEnvironment,
  ollamaCloudEnvironment,
  readEnvironment,
  resolveDirectories,
} from "./env";

describe("起動の環境変数", () => {
  it.each([
    [
      "runner",
      { NODE_ENV: "production", MANTRA_AGENT: "fake" },
      "本番では MANTRA_AGENT を指定できません。",
    ],
    [
      "runner",
      { NODE_ENV: "production", MANTRA_AGENT_SCRIPT: "/script" },
      "本番では MANTRA_AGENT_SCRIPT を指定できません。",
    ],
    [
      "runner",
      { NODE_ENV: "production", MANTRA_GH: "/script" },
      "本番では MANTRA_GH を指定できません。",
    ],
    [
      "server",
      { NODE_ENV: "production", MANTRA_GH: "/script" },
      "本番では MANTRA_GH を指定できません。",
    ],
    [
      "runner",
      { MANTRA_AGENT: "fake" },
      "MANTRA_AGENT=fake には読み取り可能な MANTRA_AGENT_SCRIPT が必要です。",
    ],
    [
      "runner",
      { MANTRA_AGENT: "fake", MANTRA_AGENT_SCRIPT: "/missing" },
      "MANTRA_AGENT=fake には読み取り可能な MANTRA_AGENT_SCRIPT が必要です。",
    ],
    ["server", { PORT: "bad" }, "PORT は 1〜65535 の整数で指定してください。"],
    ["server", { PORT: "0" }, "PORT は 1〜65535 の整数で指定してください。"],
    ["server", { PORT: "65536" }, "PORT は 1〜65535 の整数で指定してください。"],
    [
      "runner",
      { MANTRA_RUNNER_SOCKET: "a".repeat(104) },
      "MANTRA_RUNNER_SOCKET は 103 バイト以内で指定してください。",
    ],
    [
      "server",
      { MANTRA_RUNNER_SOCKET: "あ".repeat(35) },
      "MANTRA_RUNNER_SOCKET は 103 バイト以内で指定してください。",
    ],
  ] as const)("%s が不正な設定 %j で起動すると理由を返す", (role, env, message) => {
    expect(readEnvironment(role, env, "/home/test", () => false)._unsafeUnwrapErr()).toEqual({
      message,
    });
  });

  it("本番の画面サーバーはログイン名なしで起動できる", () => {
    expect(
      readEnvironment("server", { NODE_ENV: "production" }, "/home/test", () => false).isOk(),
    ).toBe(true);
  });

  it("既定と有効な偽物の設定を読む", () => {
    expect(
      readEnvironment(
        "runner",
        {
          MANTRA_AGENT: "fake",
          MANTRA_AGENT_SCRIPT: "/script",
          MANTRA_RUNNER_SOCKET: "a".repeat(103),
          MANTRA_ANTHY_DIC: "/dic/anthy.dic",
        },
        "/home/test",
        () => true,
      )._unsafeUnwrap(),
    ).toEqual({
      directories: {
        data: "/home/test/.local/share/mantra",
        state: "/home/test/.local/state/mantra",
        runtime: "/home/test/.local/state/mantra",
      },
      socket: "a".repeat(103),
      port: 4580,
      agent: "fake",
      agentScript: "/script",
      ghScript: null,
      anthyDictionary: "/dic/anthy.dic",
      ollamaApiKey: null,
      fireworksApiKey: null,
      appRepository: null,
      claudeConfigDir: null,
      codexHome: null,
      logLevel: "info",
    });
    expect(
      readEnvironment(
        "server",
        { NODE_ENV: "production", PORT: "5180" },
        "/home/test",
        () => false,
      )._unsafeUnwrap(),
    ).toEqual({
      directories: {
        data: "/home/test/.local/share/mantra",
        state: "/home/test/.local/state/mantra",
        runtime: "/home/test/.local/state/mantra",
      },
      socket: "/home/test/.local/state/mantra/runner.sock",
      port: 5180,
      agent: "real",
      agentScript: null,
      ghScript: null,
      anthyDictionary: null,
      ollamaApiKey: null,
      fireworksApiKey: null,
      appRepository: null,
      claudeConfigDir: null,
      codexHome: null,
      logLevel: "info",
    });
  });

  it("CLAUDE_CONFIG_DIR と CODEX_HOME は絶対パスのときだけ読み、空や相対パスは使わない", () => {
    const read = (env: Record<string, string>) =>
      readEnvironment("server", env, "/home/test", () => false)._unsafeUnwrap();
    expect(read({ CLAUDE_CONFIG_DIR: "/cfg/claude", CODEX_HOME: "/cfg/codex" })).toMatchObject({
      claudeConfigDir: "/cfg/claude",
      codexHome: "/cfg/codex",
    });
    expect(read({ CLAUDE_CONFIG_DIR: "", CODEX_HOME: "" })).toMatchObject({
      claudeConfigDir: null,
      codexHome: null,
    });
    expect(read({ CLAUDE_CONFIG_DIR: "claude", CODEX_HOME: "./codex" })).toMatchObject({
      claudeConfigDir: null,
      codexHome: null,
    });
  });
  it.each([
    ["runner", "secret", "secret"],
    ["runner", "", null],
    ["server", "secret", null],
  ] as const)(
    "%s の OLLAMA_API_KEY が %j のとき ollamaApiKey は %j になる",
    (role, value, expected) => {
      expect(
        readEnvironment(role, { OLLAMA_API_KEY: value }, "/home/test", () => false)._unsafeUnwrap()
          .ollamaApiKey,
      ).toBe(expected);
    },
  );
  it.each([
    ["runner", "fw-secret", "fw-secret"],
    ["runner", "", null],
    ["server", "fw-secret", null],
  ] as const)(
    "%s の FIREWORKS_API_KEY が %j のとき fireworksApiKey は %j になる",
    (role, value, expected) => {
      expect(
        readEnvironment(
          role,
          { FIREWORKS_API_KEY: value },
          "/home/test",
          () => false,
        )._unsafeUnwrap().fireworksApiKey,
      ).toBe(expected);
    },
  );
});

describe("データの置き場所", () => {
  const defaults = {
    data: "/home/test/.local/share/mantra",
    state: "/home/test/.local/state/mantra",
    runtime: "/home/test/.local/state/mantra",
  };

  it.each([
    ["無い", undefined, defaults],
    ["空", "", defaults],
    ["相対パス", "relative/dir", defaults],
    [
      "絶対パス",
      "/xdg",
      { data: "/xdg/data/mantra", state: "/xdg/state/mantra", runtime: "/xdg/runtime/mantra" },
    ],
  ] as const)("XDG の環境変数が%sとき、3 つのディレクトリを決める", (_, base, expected) => {
    const env =
      base === undefined
        ? {}
        : {
            XDG_DATA_HOME: base && `${base}/data`,
            XDG_STATE_HOME: base && `${base}/state`,
            XDG_RUNTIME_DIR: base && `${base}/runtime`,
          };
    expect(resolveDirectories(env, "/home/test")).toEqual(expected);
  });

  it("XDG_RUNTIME_DIR が無ければ、実行時のディレクトリに状態のディレクトリを使う", () => {
    expect(
      resolveDirectories(
        { XDG_DATA_HOME: "/xdg/data", XDG_STATE_HOME: "/xdg/state" },
        "/home/test",
      ),
    ).toEqual({
      data: "/xdg/data/mantra",
      state: "/xdg/state/mantra",
      runtime: "/xdg/state/mantra",
    });
  });

  it("ランナーのソケットは、指定が無ければ実行時のディレクトリに置く", () => {
    expect(
      readEnvironment(
        "server",
        { XDG_RUNTIME_DIR: "/run/user" },
        "/home/test",
        () => false,
      )._unsafeUnwrap().socket,
    ).toBe("/run/user/mantra/runner.sock");
  });
});

describe("AI に渡す環境変数", () => {
  it("PATH が無ければ PATH を足さない", () => {
    expect(
      agentEnvironment({ NODE_ENV: "production", HOME: "/h" }, "/repo/node_modules/.bin"),
    ).toEqual({
      HOME: "/h",
    });
  });
});

describe("Ollama Cloud の環境変数", () => {
  it("Ollama Cloud の実行には専用の接続先と認証を渡し、ほかの認証・接続先・モデル・effort の指定を引き継がない", () => {
    expect(
      ollamaCloudEnvironment(
        {
          PATH: "/usr/bin",
          ANTHROPIC_BASE_URL: "https://api.anthropic.com",
          ANTHROPIC_AUTH_TOKEN: "old",
          ANTHROPIC_API_KEY: "old-key",
          ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus",
          CLAUDE_CODE_USE_BEDROCK: "1",
          CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "0",
          CLAUDE_CODE_NO_MODEL_FALLBACK: "0",
          CLAUDE_CODE_EFFORT_LEVEL: "low",
          CLAUDE_CONFIG_DIR: "/config",
          OLLAMA_API_KEY: "secret",
          FIREWORKS_API_KEY: "fw-secret",
          HOME: "/home/test",
        },
        "secret",
        "deepseek-v4.1-flash:1214",
      ),
    ).toEqual({
      PATH: "/usr/bin",
      CLAUDE_CONFIG_DIR: "/config",
      HOME: "/home/test",
      ANTHROPIC_BASE_URL: "https://ollama.com",
      ANTHROPIC_AUTH_TOKEN: "secret",
      ANTHROPIC_API_KEY: "",
      CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
      CLAUDE_CODE_NO_MODEL_FALLBACK: "1",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "deepseek-v4.1-flash:1214",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "deepseek-v4.1-flash:1214",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "deepseek-v4.1-flash:1214",
      CLAUDE_CODE_SUBAGENT_MODEL: "deepseek-v4.1-flash:1214",
      CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1",
    });
  });

  it("AI に渡す共通の環境から OLLAMA_API_KEY と FIREWORKS_API_KEY を外す", () => {
    expect(
      agentEnvironment(
        { PATH: "/usr/bin", OLLAMA_API_KEY: "secret", FIREWORKS_API_KEY: "fw-secret" },
        undefined,
      ),
    ).toEqual({
      PATH: "/usr/bin",
    });
  });
});

describe("Fireworks の環境変数", () => {
  it("Fireworks の実行には Fireworks の接続先と認証、ツール検索の有効化を渡し、ほかの認証・接続先・モデル・effort の指定やキーを引き継がない", () => {
    const model = "deepseek-v4p1-flash-1214-ultrafast";
    expect(
      fireworksEnvironment(
        {
          PATH: "/usr/bin",
          ANTHROPIC_BASE_URL: "https://ollama.com",
          ANTHROPIC_AUTH_TOKEN: "ollama-secret",
          ANTHROPIC_API_KEY: "old-key",
          CLAUDE_CODE_NO_MODEL_FALLBACK: "0",
          CLAUDE_CODE_EFFORT_LEVEL: "low",
          CLAUDE_CONFIG_DIR: "/config",
          OLLAMA_API_KEY: "ollama-secret",
          FIREWORKS_API_KEY: "fw-secret",
          ENABLE_TOOL_SEARCH: "false",
          HOME: "/home/test",
        },
        "fw-secret",
        model,
      ),
    ).toEqual({
      PATH: "/usr/bin",
      CLAUDE_CONFIG_DIR: "/config",
      HOME: "/home/test",
      ANTHROPIC_BASE_URL: "https://api.fireworks.ai/inference",
      ANTHROPIC_AUTH_TOKEN: "fw-secret",
      ANTHROPIC_API_KEY: "",
      CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
      CLAUDE_CODE_NO_MODEL_FALLBACK: "1",
      ANTHROPIC_DEFAULT_OPUS_MODEL: model,
      ANTHROPIC_DEFAULT_SONNET_MODEL: model,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
      CLAUDE_CODE_SUBAGENT_MODEL: model,
      CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1",
      ENABLE_TOOL_SEARCH: "true",
    });
  });
});

import { allowsRequestAuthority } from "./network-access";
import { createLifecycleDependencies } from "./modules/conversation/adapter/lifecycle-dependencies";
import type { LifecycleDependencies } from "./modules/conversation/domain/lifecycle";
import { ulid } from "ulid";
import { createConversationDependencies } from "./modules/conversation/adapter/dependencies";
import type { ConversationDependencies } from "./modules/conversation/domain/ports";
import { homedir } from "node:os";
import { join } from "node:path";
import { createProgressRepository } from "./modules/conversation/adapter/progress-repository";
import { createMessageRepository } from "./modules/conversation/adapter/message-repository";
import type { MessageDependencies } from "./modules/conversation/domain/message-port";
import type { ProgressDependencies } from "./modules/conversation/domain/progress-port";
import { WebSocketServer, type WebSocket } from "ws";
import { RunnerLink } from "./runner-link";
import { WsHub } from "./ws-hub";
import type { NotificationPush } from "./modules/inbox/domain/push-port";
import { createInboxRepository, formatResetTime } from "./modules/inbox/adapter/inbox-repository";
import { createLogger, type Logger } from "../shared/log";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { err, ok, type Result } from "neverthrow";
import type { OpenedDatabase } from "../shared/db/open";
import { startDatabase, type StartupError, type StartupOptions } from "../shared/db/startup";
import { resolveDirectories } from "../shared/env";
import { dictionaryCandidates } from "./modules/ime/adapter/dictionary";
import type { ImeDependencies } from "./modules/ime/adapter/routes";
import { createLearningStore } from "./modules/ime/adapter/learning-store";
import { createPtySessions, type PtySessions } from "./modules/workspace/adapter/pty-session";
import {
  createWorktreeDependencies,
  createTerminalDependencies,
} from "./modules/workspace/adapter/worktree-dependencies";
import type { WorktreeGitPort } from "./modules/workspace/domain/worktree-ports";
import { connectCommandShell } from "./modules/workspace/adapter/command-shell-ws";
import {
  createShellCompletionWorker,
  type ShellCompletionWorker,
} from "./modules/workspace/adapter/shell-completion-worker";
import type { TerminalDependencies } from "./modules/workspace/domain/terminal-ports";
import { connectTerminal } from "./modules/workspace/adapter/terminal-ws";
import { WorktreePreparationRunner } from "./modules/workspace/adapter/worktree-preparation-runner";
import { createConversationWorkspacePort } from "./modules/workspace/adapter/conversation-workspace-port";

export type UpgradeHandler = (request: IncomingMessage, socket: Duplex, head: Buffer) => void;

export type UpgradeCapableServer = {
  on(event: "upgrade", listener: UpgradeHandler): unknown;
};

const WS_PATH = "/ws";
const TERMINAL_PREFIX = "/ws/terminals/";

function rejectUpgrade(socket: Duplex, status: 401 | 404, message: string): void {
  const body = JSON.stringify({
    error: {
      code: status === 401 ? "unauthorized" : "not_found",
      message,
    },
  });
  const reason = status === 401 ? "Unauthorized" : "Not Found";
  socket.end(
    `HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
}

export function createUpgradeHandler(options: {
  terminals: Pick<PtySessions, "find">;
  commandShell?: TerminalDependencies;
  hostnames?: ReadonlySet<string>;
  connectHub?: (client: WebSocket) => void;
  // ほかに upgrade を受け取るリスナー (開発時の Vite の HMR) がいないときに true にする。
  closeUnhandled?: boolean;
}): UpgradeHandler {
  const wss = new WebSocketServer({ noServer: true });
  return (request, socket, head) => {
    // Node の HTTP サーバーは upgrade の時点でソケットの error リスナーを外す。
    // リスナーの無いソケットに相手からの切断 (ECONNRESET) が届くと、プロセスごと落ちる。
    socket.on("error", () => socket.destroy());
    let path: string;
    try {
      path = new URL(request.url ?? "/", "http://localhost").pathname;
    } catch {
      socket.destroy();
      return;
    }
    // Vite の HMR も同じ httpServer の upgrade を受ける。対象外のパスは別のリスナーに任せる。
    const connectHub = path === WS_PATH ? options.connectHub : undefined;
    const isTerminal = path.startsWith(TERMINAL_PREFIX);
    const commandShell = path === "/ws/command-shell" ? options.commandShell : undefined;
    if (!connectHub && !isTerminal && !commandShell) {
      if (options.closeUnhandled) socket.destroy();
      return;
    }
    if (socket.destroyed || !socket.writable) return;
    try {
      if (options.hostnames && !allowsRequestAuthority(request.headers.host, options.hostnames)) {
        socket.destroy();
        return;
      }
      const origin = request.headers.origin;
      const protocol = "encrypted" in request.socket && request.socket.encrypted ? "https" : "http";
      if (
        origin !== undefined &&
        origin !== new URL(`${protocol}://${request.headers.host}`).origin
      ) {
        rejectUpgrade(socket, 401, "アプリを開いた画面から接続してください。");
        return;
      }
      if (commandShell) {
        wss.handleUpgrade(request, socket, head, (client) =>
          connectCommandShell(client, commandShell),
        );
        return;
      }
      if (connectHub) {
        wss.handleUpgrade(request, socket, head, connectHub);
        return;
      }
      const terminal = options.terminals.find(path.slice(TERMINAL_PREFIX.length));
      if (!terminal) {
        rejectUpgrade(socket, 404, "ターミナルは終了しています。");
        return;
      }
      wss.handleUpgrade(request, socket, head, (client) => connectTerminal(client, terminal));
    } catch {
      socket.destroy();
    }
  };
}

const terminalSessions = createPtySessions({
  log: (entry) => log(entry),
  changed: (projectId) => hub?.inbox([], projectId === null ? [] : [projectId], false),
});
export function getPtySessions(): PtySessions {
  return terminalSessions;
}

let shellCompletionWorker: ShellCompletionWorker | undefined;
export function getShellCompletionWorker(): ShellCompletionWorker {
  return (shellCompletionWorker ??= createShellCompletionWorker({
    env: process.env,
    home: homedir(),
    log: writeRuntimeLog,
  }));
}
export async function closeShellCompletion(): Promise<void> {
  const worker = shellCompletionWorker;
  shellCompletionWorker = undefined;
  await worker?.close();
}

function connectWsHub(client: WebSocket, target?: WsHub): void {
  target?.add(client);
  client.on("message", (data) => {
    try {
      target?.receive(
        client,
        JSON.parse(
          (data instanceof ArrayBuffer
            ? Buffer.from(data)
            : Array.isArray(data)
              ? Buffer.concat(data)
              : data
          ).toString(),
        ),
      );
    } catch {
      log({
        level: "warn",
        component: "server.ws",
        message: "配信の要求を読み取れませんでした。",
      });
    }
  });
  client.on("close", () => target?.remove(client));
  client.on("error", () => {
    target?.remove(client);
    log({ level: "warn", component: "server.ws", message: "配信の接続が切れました。" });
  });
}

type UpgradeDependencies = { hub?: () => WsHub | undefined; hostnames?: ReadonlySet<string> };

export function createRuntimeUpgradeHandler({
  hub: getHub = () => hub,
  hostnames,
  closeUnhandled,
}: UpgradeDependencies & { closeUnhandled?: boolean } = {}): UpgradeHandler {
  return createUpgradeHandler({
    terminals: terminalSessions,
    commandShell: createTerminalDependencies(getDatabase, terminalSessions),
    hostnames,
    connectHub: (client) => connectWsHub(client, getHub()),
    closeUnhandled,
  });
}

// upgrade を受け取るリスナーがこれだけのサーバー (本番) に付ける。
export function attachUpgradeHandler(
  server: UpgradeCapableServer,
  deps?: UpgradeDependencies,
): void {
  server.on("upgrade", createRuntimeUpgradeHandler({ ...deps, closeUnhandled: true }));
}

let database: OpenedDatabase | undefined;
let hub: WsHub | undefined;
let runner: RunnerLink | undefined;
let initializing: Promise<Result<void, StartupError>> | undefined;
let worktreeGit: WorktreeGitPort | undefined;
let conversationDependencies: ConversationDependencies | undefined;
let preparationRunner: WorktreePreparationRunner | undefined;
const serialQueues = new Map<string, Promise<unknown>>();
export function conversationSerial<T>(id: string, run: () => Promise<T>): Promise<T> {
  const previous = serialQueues.get(id) ?? Promise.resolve();
  const task = previous.then(run, run);
  serialQueues.set(id, task);
  const cleanup = () => {
    if (serialQueues.get(id) === task) serialQueues.delete(id);
  };
  void task.then(cleanup, cleanup);
  return task;
}
const now = () => Date.now();
let log: Logger = createLogger({
  now: () => Date.now(),
  write: (line) => console.log(line),
  level: "info",
});
export const writeRuntimeLog: Logger = (entry) => log(entry);
const heartbeat = setInterval(() => {
  hub?.ping();
}, 20_000);
heartbeat.unref();

export async function initializeRuntime(
  options?: Partial<StartupOptions>,
  connection?: {
    socket?: string;
    log?: Logger;
    notificationPush?: NotificationPush;
    worktreeGit?: WorktreeGitPort;
  },
): Promise<Result<void, StartupError>> {
  if (database !== undefined) return ok(undefined);
  worktreeGit = connection?.worktreeGit;
  if (initializing) return initializing;
  initializing = (async () => {
    const directories = options?.directories ?? resolveDirectories(process.env, homedir());
    const result = await startDatabase({ ...options, directories });
    if (result.isErr()) return err(result.error);
    database = result.value;
    if (connection?.log) log = connection.log;
    hub = new WsHub(database.sqlite, {
      inbox: {
        repository: createInboxRepository(() => getDatabase().db),
        resetTime: formatResetTime,
      },
      now,
      id: ulid,
      notificationPush: connection?.notificationPush,
      onError: () =>
        log({
          level: "error",
          component: "server.inbox",
          message: "一覧のお知らせの記録を更新できませんでした。",
        }),
    });
    runner = new RunnerLink({
      socket:
        connection?.socket ??
        process.env.MANTRA_RUNNER_SOCKET ??
        join(directories.runtime, "runner.sock"),
      log,
      now,
      notice: (notice) => {
        if (notice.kind === "conversation")
          conversationDependencies?.repository.reconcileSecretAnswers(notice.conversation_id);
        if (
          notice.kind === "conversation_parts" &&
          (notice.parts.includes("stage") ||
            notice.parts.includes("merge") ||
            notice.parts.includes("pull_requests"))
        ) {
          const cleanup = getLifecycleDependencies().endCleanup;
          void cleanup?.processConversation(notice.conversation_id).catch((error) => {
            writeRuntimeLog({
              level: "warn",
              component: "server.conversation",
              conversation_id: notice.conversation_id,
              message: "終了した会話の後始末に失敗しました。",
              error,
            });
          });
        }
        if (notice.kind === "merge_completed") {
          const cleanup = getLifecycleDependencies().mergeCleanup;
          void cleanup?.processConversation(notice.conversation_id).catch((error) => {
            writeRuntimeLog({
              level: "warn",
              component: "server.worktree",
              conversation_id: notice.conversation_id,
              message: "マージが済んだときの片付けに失敗しました。",
              error,
            });
          });
        }
        hub?.notice(notice, false);
      },
      connection: (connected) => {
        if (connected) {
          conversationDependencies?.repository.reconcileSecretAnswers();
          const cleanup = getLifecycleDependencies().mergeCleanup;
          void cleanup?.processPending().catch((error) => {
            writeRuntimeLog({
              level: "warn",
              component: "server.worktree",
              message: "マージが済んだときの片付けに失敗しました。",
              error,
            });
          });
        }
        hub?.connection(connected);
      },
    });
    runner.start();
    getWorktreePreparationRunner().recover();
    void getLifecycleDependencies()
      .endCleanup?.processPending()
      .catch((error) => {
        writeRuntimeLog({
          level: "warn",
          component: "server.conversation",
          message: "終了した会話の通知の取り下げを試し直せませんでした。",
          error,
        });
      });
    const mergeCleanup = getLifecycleDependencies().mergeCleanup;
    void mergeCleanup?.processPending().catch((error) => {
      writeRuntimeLog({
        level: "warn",
        component: "server.worktree",
        message: "マージが済んだときの片付けに失敗しました。",
        error,
      });
    });
    return ok(undefined);
  })();
  const result = await initializing;
  initializing = undefined;
  return result;
}

export function getDatabase(): OpenedDatabase {
  if (database === undefined) throw new Error("データベースがまだ開かれていません");
  return database;
}

export function getImeDependencies(anthyDictionary: string | null): ImeDependencies {
  return {
    dictionary: { configured: anthyDictionary, candidates: dictionaryCandidates(homedir()) },
    learning: createLearningStore(getDatabase().sqlite),
  };
}

let progressDependencies: ProgressDependencies | undefined;

export function getProgressDependencies(): ProgressDependencies {
  const { db, sqlite } = getDatabase();
  progressDependencies ??= { repository: createProgressRepository(db, sqlite) };
  return progressDependencies;
}

export function getRunnerLink(): RunnerLink {
  if (!runner) throw new Error("ランナーとの接続が初期化されていません");
  return runner;
}
export function getMessageDependencies(): MessageDependencies {
  return { runner: getRunnerLink(), repository: createMessageRepository(getDatabase()), now };
}
export function getWsHub(): WsHub {
  if (!hub) throw new Error("配信が初期化されていません");
  return hub;
}

export function getConversationDependencies(): ConversationDependencies {
  return (conversationDependencies ??= {
    ...createConversationDependencies({
      sqlite: getDatabase().sqlite,
      runner: {
        call: async (...args: Parameters<RunnerLink["call"]>) => {
          const response = await getRunnerLink().forward(...args);
          return ok({ status: response.status, body: (await response.json()) as unknown });
        },
      },
      id: ulid,
      now,
      changed: (id, parts) =>
        getWsHub().notice({ kind: "conversation_parts", conversation_id: id, parts }),
      reopened: (ids) =>
        ids.forEach((id) =>
          getWsHub().notice({ kind: "conversation_parts", conversation_id: id, parts: [] }),
        ),
      scheduleRetry: (conversationId) => {
        void getRunnerLink()
          .forward("POST", "/schedule/retry", { conversation_id: conversationId })
          .catch(() => undefined);
      },
    }),
    inboxChanged: (projectIds) => getWsHub().inbox([], projectIds, false),
  });
}

export function getWorktreePreparationRunner(): WorktreePreparationRunner {
  return (preparationRunner ??= new WorktreePreparationRunner({
    database: getDatabase,
    ...(worktreeGit ? { git: worktreeGit } : {}),
    now,
    schedule: (callback, milliseconds) => {
      const timer = setTimeout(callback, milliseconds);
      return () => clearTimeout(timer);
    },
    changed: (conversationId, projectId) => {
      const hub = getWsHub();
      hub.conversationParts(conversationId, ["workspace"]);
      hub.inbox([], [projectId], false);
    },
    deliver: async (conversationId) => {
      const response = await getRunnerLink().forward(
        "POST",
        `/conversations/${encodeURIComponent(conversationId)}/queue/deliver`,
        { from_preparation: true },
      );
      if (!response.ok)
        writeRuntimeLog({
          level: "warn",
          component: "server.worktree",
          conversation_id: conversationId,
          message: "預けた指示を届けられませんでした。",
        });
    },
    serial: conversationSerial,
    log: (message, error) =>
      writeRuntimeLog({
        level: "warn",
        component: "server.worktree",
        message,
        ...(error === undefined ? {} : { error }),
      }),
  }));
}

export async function shutdownWorktreePreparation(): Promise<void> {
  await preparationRunner?.shutdown();
}

let lifecycleDependencies: LifecycleDependencies | undefined;

export function getLifecycleDependencies(): LifecycleDependencies {
  lifecycleDependencies ??= createLifecycleDependencies({
    database: getDatabase,
    runner: getRunnerLink(),
    workspace: createConversationWorkspacePort(
      createWorktreeDependencies(getDatabase, {
        ...(worktreeGit && { git: worktreeGit }),
        terminals: terminalSessions,
        inboxChanged: (projectIds) => getWsHub().inbox([], projectIds, false),
        log: (message, error) =>
          writeRuntimeLog({
            level: "warn",
            component: "server.worktree",
            message,
            ...(error === undefined ? {} : { error }),
          }),
      }),
    ),
    log: writeRuntimeLog,
    now,
    withdraw: (target) => getWsHub().withdrawNotifications(target),
    changed: (projectId, ids, parentId) => {
      const hub = getWsHub();
      if (parentId) hub.conversationParts(parentId, ["stock", "threads"]);
      hub.inbox(ids, [projectId]);
    },
    conversationChanged: (ids) =>
      ids.forEach((id) =>
        getWsHub().notice({ kind: "conversation_parts", conversation_id: id, parts: [] }),
      ),
    mergeChanged: (ids) =>
      ids.forEach((id) =>
        getWsHub().notice({ kind: "conversation_parts", conversation_id: id, parts: ["merge"] }),
      ),
    workspaceChanged: (ids) =>
      ids.forEach((id) =>
        getWsHub().notice({
          kind: "conversation_parts",
          conversation_id: id,
          parts: ["workspace"],
        }),
      ),
    serial: conversationSerial,
  });
  return lifecycleDependencies;
}

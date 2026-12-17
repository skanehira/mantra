import { execFile } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";
import { createTempHome, removeTempHome } from "../shared/db/test-helpers";

const relay = fileURLToPath(new URL("./dsh-reminder-relay.mjs", import.meta.url));

async function serve(
  socketPath: string,
  handler: (request: IncomingMessage, body: unknown, response: ServerResponse) => void,
): Promise<Server> {
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    handler(request, text === "" ? undefined : JSON.parse(text), response);
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  return server;
}

function run(args: string[], env: Record<string, string>) {
  return new Promise<{ stdout: string; stderr: string; exit: number | null }>((resolve) => {
    execFile(
      process.execPath,
      [relay, ...args],
      { env: { PATH: process.env.PATH ?? "", ...env }, encoding: "utf8" },
      (error, stdout, stderr) => {
        resolve({ stdout, stderr, exit: error ? ((error as { code?: number }).code ?? 1) : 0 });
      },
    );
  });
}

it("催促の中継は要求とツールの終わりをランナーのソケットに送り、返った文だけを標準出力に書く", async () => {
  const home = createTempHome();
  const socketPath = join(home, "runner.sock");
  const received: {
    path: string;
    method: string;
    token: string | undefined;
    contentType: string | undefined;
    body: unknown;
  }[] = [];
  const server = await serve(socketPath, (request, body, response) => {
    received.push({
      path: request.url ?? "",
      method: request.method ?? "",
      token: request.headers["x-sukuna-timeline-token"] as string | undefined,
      contentType: request.headers["content-type"],
      body,
    });
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ text: "計画を書いてください" }));
  });
  try {
    const env = {
      SUKUNA_REMINDERS_SOCKET: socketPath,
      SUKUNA_REMINDERS_TOKEN: "token-1",
      SUKUNA_REMINDERS_SESSION: "session-1",
    };
    const request = await run(["request"], env);
    const ok = await run(["tool", "bash", "call-1", "ok"], env);
    const failed = await run(["tool", "mcp__sukuna__timeline_tasks", "call-2", "error"], env);
    expect([request, ok, failed]).toEqual([
      { stdout: "計画を書いてください", stderr: "", exit: 0 },
      { stdout: "計画を書いてください", stderr: "", exit: 0 },
      { stdout: "計画を書いてください", stderr: "", exit: 0 },
    ]);
    expect(received).toEqual([
      {
        path: "/dsh/reminders",
        method: "POST",
        token: "token-1",
        contentType: "application/json",
        body: { sessionId: "session-1", event: "request" },
      },
      {
        path: "/dsh/reminders",
        method: "POST",
        token: "token-1",
        contentType: "application/json",
        body: {
          sessionId: "session-1",
          event: "tool",
          name: "bash",
          callId: "call-1",
          succeeded: true,
        },
      },
      {
        path: "/dsh/reminders",
        method: "POST",
        token: "token-1",
        contentType: "application/json",
        body: {
          sessionId: "session-1",
          event: "tool",
          name: "mcp__sukuna__timeline_tasks",
          callId: "call-2",
          succeeded: false,
        },
      },
    ]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    removeTempHome(home);
  }
});

it("催促の中継は要求の形が違うときは送らず、ソケットが無いときは何も書かない", async () => {
  const home = createTempHome();
  const missing = join(home, "missing.sock");
  const reached = join(home, "reached.sock");
  let hits = 0;
  const server = await serve(reached, (_request, _body, response) => {
    hits++;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ text: null }));
  });
  try {
    const env = {
      SUKUNA_REMINDERS_TOKEN: "token-1",
      SUKUNA_REMINDERS_SESSION: "session-1",
    };
    expect({
      missing: await run(["request"], { ...env, SUKUNA_REMINDERS_SOCKET: missing }),
      noToken: await run(["request"], {
        ...env,
        SUKUNA_REMINDERS_SOCKET: reached,
        SUKUNA_REMINDERS_TOKEN: "",
      }),
      noSession: await run(["request"], {
        ...env,
        SUKUNA_REMINDERS_SOCKET: reached,
        SUKUNA_REMINDERS_SESSION: "",
      }),
      toolWithoutCallId: await run(["tool", "bash"], { ...env, SUKUNA_REMINDERS_SOCKET: reached }),
      unknownEvent: await run(["other"], { ...env, SUKUNA_REMINDERS_SOCKET: reached }),
      noArgs: await run([], { ...env, SUKUNA_REMINDERS_SOCKET: reached }),
      empty: await run(["request"], { ...env, SUKUNA_REMINDERS_SOCKET: reached }),
    }).toEqual({
      missing: { stdout: "", stderr: "", exit: 0 },
      noToken: { stdout: "", stderr: "", exit: 0 },
      noSession: { stdout: "", stderr: "", exit: 0 },
      toolWithoutCallId: { stdout: "", stderr: "", exit: 0 },
      unknownEvent: { stdout: "", stderr: "", exit: 0 },
      noArgs: { stdout: "", stderr: "", exit: 0 },
      empty: { stdout: "", stderr: "", exit: 0 },
    });
    expect(hits).toBe(1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    removeTempHome(home);
  }
});

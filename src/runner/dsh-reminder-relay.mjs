import { request } from "node:http";

const socketPath = process.env.SUKUNA_REMINDERS_SOCKET;
const token = process.env.SUKUNA_REMINDERS_TOKEN;
const sessionId = process.env.SUKUNA_REMINDERS_SESSION;

function body(args) {
  const [kind, name, callId, outcome] = args;
  if (kind === "request") return { sessionId, event: "request" };
  if (kind === "tool" && name && callId)
    return { sessionId, event: "tool", name, callId, succeeded: outcome === "ok" };
  return undefined;
}

function ask(input) {
  return new Promise((resolve) => {
    if (!socketPath || !token || !sessionId) {
      resolve(null);
      return;
    }
    const req = request(
      {
        socketPath,
        path: "/dsh/reminders",
        method: "POST",
        headers: { "x-sukuna-timeline-token": token, "content-type": "application/json" },
        timeout: 5_000,
      },
      async (response) => {
        try {
          if (response.statusCode !== 200) {
            resolve(null);
            return;
          }
          let text = "";
          response.setEncoding("utf8");
          for await (const chunk of response) text += chunk;
          resolve(JSON.parse(text).text ?? null);
        } catch {
          resolve(null);
        }
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
    req.end(JSON.stringify(input));
  });
}

const input = body(process.argv.slice(2));
if (input) {
  const text = await ask(input);
  if (typeof text === "string" && text.length > 0) process.stdout.write(text);
}

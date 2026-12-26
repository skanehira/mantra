import type { AnthyContext, AnthyPort, AnthySegment } from "./anthy-port";
import { createImeEngine, type ImeEngine } from "./engine";

export type FakeAnthy = {
  port: AnthyPort;
  commits: string[][];
  calls: string[];
  registered: [string, string][];
};

export const missingDictionaryMessage =
  "日本語入力の辞書が見つかりません。Mac に anthy-unicode を入れてください";

export type TestIme = {
  engine: ImeEngine;
  anthy: FakeAnthy;
  notices: [string, string][];
  requests: { url: string; method: string; body?: string }[];
  settle: () => Promise<void>;
  runTimers: () => Promise<void>;
};

export function createTestIme({
  words = {},
  splits = {},
  dictionary = true,
  loadFailures = 0,
}: {
  words?: Record<string, string[]>;
  splits?: Record<string, number[]>;
  dictionary?: boolean;
  loadFailures?: number;
} = {}): TestIme {
  const anthy = fakeAnthy(words, splits);
  const notices: [string, string][] = [];
  const requests: { url: string; method: string; body?: string }[] = [];
  const timers: { fn: () => void; cancelled: boolean }[] = [];
  let failures = loadFailures;
  const settle = async () => {
    for (let tick = 0; tick < 10; tick++) await Promise.resolve();
  };
  const engine = createImeEngine({
    request: async (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      const method = init?.method ?? "GET";
      requests.push({
        url,
        method,
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
      });
      if (url === "/api/ime/dictionary")
        return dictionary
          ? new Response(new Uint8Array([1]))
          : Response.json(
              { error: { code: "ime_dictionary_missing", message: missingDictionaryMessage } },
              { status: 404 },
            );
      return Response.json({ files: [] });
    },
    load: async () => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("load failed");
      }
      const encoder = new TextEncoder();
      return {
        port: anthy.port,
        learningFiles: () => [
          ...(anthy.commits.length > 0
            ? [
                {
                  name: "last-record2_default.utf8",
                  content: encoder.encode(
                    anthy.commits.map((segments) => segments.join("")).join("\n"),
                  ),
                },
              ]
            : []),
          ...(anthy.registered.length > 0
            ? [
                {
                  name: "private_words_default",
                  content: encoder.encode(
                    anthy.registered.map(([reading, word]) => `${reading} ${word}\n`).join(""),
                  ),
                },
              ]
            : []),
        ],
      };
    },
    notify: (message, kind) => notices.push([message, kind]),
    schedule: (fn) => {
      const timer = { fn, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  });
  const runTimers = async () => {
    const pending = timers.filter(({ cancelled }) => !cancelled);
    timers.length = 0;
    for (const timer of pending) timer.fn();
    await settle();
  };
  return { engine, anthy, notices, requests, settle, runTimers };
}

export function fakeAnthy(
  words: Record<string, string[]>,
  splits: Record<string, number[]> = {},
): FakeAnthy {
  const commits: string[][] = [];
  const calls: string[] = [];
  const registered: [string, string][] = [];
  const port: AnthyPort = {
    createContext(): AnthyContext {
      let reading: string[] = [];
      let lengths: number[] = [];
      const segments = (): AnthySegment[] => {
        let at = 0;
        return lengths.map((length) => {
          const part = reading.slice(at, at + length).join("");
          at += length;
          return { candidates: words[part] ?? [part], length };
        });
      };
      return {
        convert(text) {
          calls.push(`convert:${text}`);
          reading = Array.from(text);
          lengths = splits[text] ?? [reading.length];
          return segments();
        },
        resize(segment, delta) {
          calls.push(`resize:${segment}:${delta}`);
          const before = lengths.slice(0, segment).reduce((sum, length) => sum + length, 0);
          const next = lengths[segment] + delta;
          if (next < 1 || before + next > reading.length) return segments();
          const rest = reading.length - before - next;
          lengths = [...lengths.slice(0, segment), next, ...(rest > 0 ? [rest] : [])];
          return segments();
        },
        commit(choices) {
          calls.push(`commit:${choices.join(",")}`);
          commits.push(segments().map(({ candidates }, index) => candidates[choices[index]]));
        },
        release() {
          calls.push("release");
        },
      };
    },
    registerWord(reading, word) {
      registered.push([reading, word]);
    },
  };
  return { port, commits, calls, registered };
}

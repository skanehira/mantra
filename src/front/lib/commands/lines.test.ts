import { describe, expect, it } from "vite-plus/test";
import type { Command } from "../../../shared/conversation/commands";
import {
  commandElapsed,
  commandListFooter,
  commandListLines,
  commandWindowLines,
  type CommandOutputDisplay,
} from "./lines";

const at = (hours: number, minutes: number) => new Date(2026, 11, 1, hours, minutes).getTime();
const now = at(15, 0);
function command(extra: Partial<Command> = {}): Command {
  return {
    id: "c1",
    description: "テストの監視",
    command: "vp run test -- --watch",
    status: "running",
    startedAt: at(14, 12),
    startSeq: 1,
    endedAt: null,
    ...extra,
  };
}
const display: CommandOutputDisplay = { loading: false, error: null, data: null };

describe("コマンドの一覧の行", () => {
  it("状態・表示名・開始時刻を並べ、説明が無ければ実際のコマンドの 1 行目、どちらも無ければ (コマンドなし) を出す", () => {
    const commands = [
      command({
        id: "described",
        description: "テストの監視",
        command: "\n  vp run test -- --watch  \n二行目",
        status: "running",
        startedAt: at(14, 12),
        startSeq: 4,
      }),
      command({
        id: "unlabeled",
        description: "",
        command: "\n  vp run test -- --watch  \n二行目",
        status: "failed",
        startedAt: at(13, 5),
        startSeq: 3,
      }),
      command({
        id: "empty",
        description: "",
        command: null,
        status: "unknown",
        startedAt: at(12, 0),
        startSeq: 2,
      }),
    ];
    const lines = commandListLines(
      commands,
      now,
      () => {},
      () => null,
    );

    expect(lines.map(({ kind, id, text, open }) => [kind, id, text, typeof open])).toEqual([
      ["row", "command:described", "実行中  テストの監視  14:12", "function"],
      ["row", "command:unlabeled", "失敗  vp run test -- --watch  13:05", "function"],
      ["row", "command:empty", "不明  (コマンドなし)  12:00", "function"],
    ]);
  });

  it("別の日の開始時刻は月日も出し、状況の語は 6 種類を日本語で出す", () => {
    const statuses = [
      ["running", "実行中"],
      ["unresponsive", "反応なし"],
      ["completed", "完了"],
      ["failed", "失敗"],
      ["stopped", "止まった"],
      ["unknown", "不明"],
    ] as const;
    const commands = statuses.map(([status], index) =>
      command({
        id: status,
        status,
        startedAt: at(14, index),
        startSeq: 10 - index,
      }),
    );

    expect(
      commandListLines(
        commands,
        at(15, 0),
        () => {},
        () => null,
      ).map((line) => line.text.split("  ")[0]),
    ).toEqual(statuses.map(([, word]) => word));
    expect(
      commandListLines(
        [command({ startedAt: new Date(2026, 10, 30, 9, 7).getTime() })],
        now,
        () => {},
        () => null,
      )[0]!.text,
    ).toBe("実行中  テストの監視  11/30 09:07");
  });

  it("端にある操作の案内は、実行中か反応なしのときだけ止める操作を並べ、割り当ての無い語は省く", () => {
    expect(
      [
        commandListFooter({ status: "running", openKey: "Enter", stopKey: "x" }),
        commandListFooter({ status: "unresponsive", openKey: "Enter", stopKey: "x" }),
        commandListFooter({ status: "completed", openKey: "Enter", stopKey: "x" }),
        commandListFooter({ status: "running", openKey: null, stopKey: "x" }),
        commandListFooter({ status: "completed", openKey: "Enter", stopKey: null }),
        commandListFooter({ status: "completed", openKey: null, stopKey: null }),
        commandListFooter({ status: undefined, openKey: "Enter", stopKey: "x" }),
      ].map((footer) => footer),
    ).toEqual([
      "Enter 開く · x 止める",
      "Enter 開く · x 止める",
      "Enter 開く",
      "x 止める",
      "Enter 開く",
      null,
      null,
    ]);
  });
});

describe("コマンドの詳細の行", () => {
  it("実行中か反応なしでないコマンドでは止めるメニューを出さず、経過は終わりの時刻までから求め、分からなければ — にする", () => {
    const completed = command({
      status: "completed",
      startedAt: at(14, 12),
      endedAt: at(14, 45),
    });
    const unknown = command({ status: "unknown", startedAt: at(14, 12), endedAt: null });

    expect(
      commandWindowLines(completed, { now, output: display }).map(({ text }) => text),
    ).not.toContain("このコマンドを止める");
    expect(commandElapsed(completed, now)).toBe("33分");
    expect(commandElapsed(unknown, now)).toBe("—");
    expect(commandElapsed(command({ status: "unresponsive" }), now)).toBe("48分");
  });

  it("「コマンド」の節には実際のコマンドの全文を改行ごとに出し、実際のコマンドが分からなければ説明、どちらも無ければ (コマンドなし) を出す", () => {
    const section = (value: Command) => {
      const texts = commandWindowLines(value, { now, output: display }).map(({ text }) => text);
      return texts.slice(texts.indexOf("コマンド") + 1, texts.indexOf("出力"));
    };

    expect(
      section(
        command({
          description: "テストの監視",
          command: "vp run test -- --watch\n二行目のコマンド",
        }),
      ),
    ).toEqual(["vp run test -- --watch", "二行目のコマンド"]);
    expect(section(command({ description: "テストの監視", command: null }))).toEqual([
      "テストの監視",
    ]);
    expect(section(command({ description: "", command: null }))).toEqual(["(コマンドなし)"]);
  });

  it("最初の読み取りが終わるまでは読み込み中と出し、失敗したら API のメッセージを出し、前に読めた出力を下に残す", () => {
    const loading = commandWindowLines(command(), {
      now,
      output: { loading: true, error: null, data: null },
    });
    const failed = commandWindowLines(command(), {
      now,
      output: {
        loading: false,
        error: "コマンドの出力を読み取れませんでした",
        data: { output: "前の出力\n", totalBytes: 12, truncated: false },
      },
    });
    const empty = commandWindowLines(command(), {
      now,
      output: {
        loading: false,
        error: null,
        data: { output: "", totalBytes: 0, truncated: false },
      },
    });

    expect(loading.slice(-1)).toEqual([{ kind: "note", text: "出力を読み込み中…" }]);
    expect(failed.slice(-3).map(({ kind, text }) => [kind, text])).toEqual([
      ["note", "出力を読み取れませんでした。"],
      ["note", "コマンドの出力を読み取れませんでした"],
      ["output", "前の出力"],
    ]);
    expect(empty.slice(-1)).toEqual([{ kind: "note", text: "まだ出力はありません。" }]);
    expect(
      commandWindowLines(command({ status: "completed" }), {
        now,
        output: {
          loading: false,
          error: null,
          data: { output: " \n\t", totalBytes: 3, truncated: false },
        },
      }).slice(-1),
    ).toEqual([{ kind: "note", text: "出力はありません。" }]);
  });
});

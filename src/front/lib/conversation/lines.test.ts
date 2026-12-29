import { describe, expect, it } from "vite-plus/test";
import { toolResultLineCount } from "../../../shared/events";
import { eventLines, questionDisplayLines, type ResultSource } from "./lines";
import { markQuestionImageFailed } from "../files/question-images";
import type { Event } from "./types";

const event = (seq: number, value: Omit<Event, "seq" | "createdAt">): Event =>
  ({ ...value, seq, createdAt: 0 }) as Event;
describe("会話の行", () => {
  it("APIエラーの複数行の詳細を一つの停止行に表示する", () => {
    expect(
      eventLines(
        event(4, {
          type: "stopped",
          payload: {
            reason: "api_error",
            detail: "Model unavailable\r\nHTTP 503\nrequest_id=req_test",
          },
        }),
        "c1",
        "/project",
      ),
    ).toEqual([
      {
        kind: "separator",
        text: "止まっています: Model unavailable HTTP 503 request_id=req_test",
        seq: 4,
      },
    ]);
  });

  it.each([
    { from: "claude", to: "codex", label: "Codex" },
    { from: "codex", to: "claude", label: "Claude Code" },
  ] as const)("送り先を $to に切り替えたことを区切りで伝える", ({ from, to, label }) => {
    expect(
      eventLines(
        { type: "agent_changed", payload: { from, to }, seq: 4, createdAt: 1 },
        "c1",
        "/project",
      ),
    ).toEqual([{ kind: "separator", text: `エージェントを ${label} に切り替えました`, seq: 4 }]);
  });
  it.each([""])("新規ファイルの空本文と末尾改行を余分な行として数えない (%j)", (content) => {
    const diff: Event = {
      seq: 4,
      createdAt: 0,
      type: "diff",
      payload: {
        tool_use_id: "tool",
        path: "new.ts",
        change: "create",
        content,
        hunks: [],
        truncated: true,
      },
    };
    expect(eventLines(diff, "c1", "/project")).toEqual([]);
  });
  it("（US-014）差分の行に、行番号と記号の分を足した変わった範囲を付け、作成したファイルの追加だけの行も本文全体にする", () => {
    const edit: Event = event(3, {
      type: "diff",
      payload: {
        tool_use_id: "tool",
        path: "a.ts",
        change: "edit",
        content: "",
        hunks: [
          {
            old_start: 12,
            old_lines: 1,
            new_start: 12,
            new_lines: 1,
            lines: ["-在庫は出荷時に減らす。", "+在庫は予約の作成時に引き当て、出荷時に減らす。"],
          },
        ],
        truncated: false,
      },
    });
    const edited = eventLines(edit, "c1", "/project");
    const created: Event = event(4, {
      type: "diff",
      payload: {
        tool_use_id: "tool",
        path: "b.ts",
        change: "create",
        content: "在庫は出荷時に減らす。\n",
        hunks: [],
        truncated: false,
      },
    });
    const added = eventLines(created, "c1", "/project");

    expect(
      [...edited, ...added].map(({ text, diffRanges }) => ({
        text,
        diffRanges: diffRanges ?? null,
      })),
    ).toEqual([
      { text: "12 -在庫は出荷時に減らす。", diffRanges: null },
      {
        text: "12 +在庫は予約の作成時に引き当て、出荷時に減らす。",
        diffRanges: [{ from: 7, to: 19 }],
      },
      { text: "1 +在庫は出荷時に減らす。", diffRanges: [{ from: 3, to: 14 }] },
    ]);
  });
  it("（US-014）1 つの差分で 500 組まではハンクをまたいでも比べ、501 組目からは比べない", () => {
    const groupLines = (count: number) => {
      const lines: string[] = [];
      for (let index = 0; index < count; index += 1) {
        lines.push("-a", "+b");
        if (index < count - 1) lines.push(" ctx");
      }
      return lines;
    };
    const diff: Event = event(5, {
      type: "diff",
      payload: {
        tool_use_id: "tool",
        path: "a.ts",
        change: "edit",
        content: "",
        hunks: [
          {
            old_start: 1,
            old_lines: 300,
            new_start: 1,
            new_lines: 300,
            lines: groupLines(300),
          },
          {
            old_start: 1000,
            old_lines: 201,
            new_start: 1000,
            new_lines: 201,
            lines: groupLines(201),
          },
        ],
        truncated: false,
      },
    });

    const lines = eventLines(diff, "c1", "/project", true);

    expect({
      compared: lines.filter((line) => line.diffRanges?.length).length,
      tail: lines
        .slice(-2)
        .map((line) => ({ kind: line.kind, diffRanges: line.diffRanges ?? null })),
    }).toEqual({
      compared: 1000,
      tail: [
        { kind: "del", diffRanges: null },
        { kind: "add", diffRanges: null },
      ],
    });
  });
  it("定期タスクから届いた指示は「定期タスク」の札と本文を出し、本文を Markdown として整える", () => {
    expect(
      eventLines(
        event(1, {
          type: "user_message",
          payload: {
            text: "定期タスク「確認」(id: t1) から届いた指示です。\n\n状態を見て",
            images: [],
            origin: "schedule",
          },
        }),
        "c1",
        "/project",
      ),
    ).toEqual([
      { kind: "speaker", text: "定期タスク", seq: 1 },
      {
        kind: "text",
        text: "定期タスク「確認」(id: t1) から届いた指示です。",
        seq: 1,
        seqLine: 0,
        markdown: true,
        band: "you",
      },
      { kind: "text", text: "", seq: 1, seqLine: 1, markdown: true, band: "you" },
      { kind: "text", text: "状態を見て", seq: 1, seqLine: 2, markdown: true, band: "you" },
    ]);
  });

  it("（US-047）画像 2 件の発言は、札と本文の行の後に、送った画像の行を貼った順に並べ、画像の API で開く", () => {
    expect(
      eventLines(
        event(1, {
          type: "user_message",
          payload: {
            text: "指示\n次の行",
            images: [
              { path: "images/c1/01J0000000000000000000000A.png", media_type: "image/png" },
              { path: "images/c1/01J0000000000000000000000B.gif", media_type: "image/gif" },
            ],
            origin: "developer",
          },
        }),
        "c1",
        "/project",
      ),
    ).toEqual([
      { kind: "text", text: "指示", seq: 1, seqLine: 0, markdown: true, band: "you" },
      { kind: "text", text: "次の行", seq: 1, seqLine: 1, markdown: true, band: "you" },
      {
        kind: "image",
        text: "画像 1 / 2",
        seq: 1,
        band: "you",
        image: {
          url: "/api/conversations/c1/images/01J0000000000000000000000A",
          alt: "画像 1 / 2",
        },
      },
      {
        kind: "image",
        text: "画像 2 / 2",
        seq: 1,
        band: "you",
        image: {
          url: "/api/conversations/c1/images/01J0000000000000000000000B",
          alt: "画像 2 / 2",
        },
      },
    ]);
  });
  it("（US-047）本文が空の発言は、札の次を画像の行にする", () => {
    expect(
      eventLines(
        event(1, {
          type: "user_message",
          payload: {
            text: "",
            images: [{ path: "images/c1/01J0000000000000000000000A.png", media_type: "image/png" }],
            origin: "developer",
          },
        }),
        "c1",
        "/project",
      ),
    ).toEqual([
      {
        kind: "image",
        text: "画像 1 / 1",
        seq: 1,
        band: "you",
        image: {
          url: "/api/conversations/c1/images/01J0000000000000000000000A",
          alt: "画像 1 / 1",
        },
      },
    ]);
  });
  it.each([
    ["Read", { file_path: "/project/src/a.ts" }, "/conversations/c1/file?path=src%2Fa.ts&line=1"],
  ])("%s の行は対象を開く先を決める", (name, input, target) => {
    const lines = eventLines(
      event(2, {
        type: "tool_use",
        payload: { tool_use_id: "tool-1", name, input, parent_tool_use_id: null },
      }),
      "c1",
      "/project",
    );
    expect(lines.map((line) => line.target?.url ?? null)).toEqual([target]);
  });
  it.each([
    { change: "edit", count: 25 },
    { change: "edit", count: 26 },
  ] as const)("$change の差分が $count 行なら25行を超えたときだけ畳む", ({ change, count }) => {
    const diff = event(3, {
      type: "diff",
      payload: {
        tool_use_id: "tool-1",
        path: "a.ts",
        change,
        content: Array.from({ length: count }, (_, i) => `line ${i + 1}`).join("\n") + "\n",
        hunks: [
          {
            old_start: 1,
            old_lines: 0,
            new_start: 1,
            new_lines: count,
            lines: Array.from({ length: count }, (_, i) => `+line ${i + 1}`),
          },
        ],
        truncated: false,
      },
    });
    const lines = eventLines(diff, "c1", "/project");
    expect(lines.map((line) => line.text)).toEqual(
      count === 25
        ? Array.from({ length: count }, (_, i) => `${i + 1} +line ${i + 1}`)
        : [
            ...Array.from({ length: 10 }, (_, i) => `${i + 1} +line ${i + 1}`),
            "残り 16 行 (Enter か zo で開く)",
          ],
    );
    expect(eventLines(diff, "c1", "/project", true).length).toBe(count);
  });
  const result = (
    seq: number,
    payload: Partial<Extract<Event, { type: "tool_result" }>["payload"]>,
  ): Event =>
    event(seq, {
      type: "tool_result",
      payload: {
        tool_use_id: "t",
        is_error: false,
        content: "",
        truncated: false,
        bytes: 0,
        ...payload,
      },
    });
  const bash = event(3, {
    type: "tool_use",
    payload: {
      tool_use_id: "t",
      name: "Bash",
      input: { command: "vp test --run\nvp check" },
      parent_tool_use_id: null,
    },
  }) as Extract<Event, { type: "tool_use" }>;
  it("本文を送らない結果は行数だけで要約し、開いても画像を出す", () => {
    const summary = result(4, {
      content: undefined,
      lines: 3,
      truncated: true,
      images: [{ id: "i1", media_type: "image/png" }],
    });
    expect(eventLines(summary, "c1", "/project", false).map((line) => line.text)).toEqual([
      "  ▸ 結果を表示 (3 行・画像 1 件)",
    ]);
    const open = eventLines(summary, "c1", "/project", true);
    expect(open[0]?.text).toBe("  ▾ 結果を隠す (3 行・画像 1 件)");
    expect(open.some((line) => line.text.includes("出力の一部は保存されていません"))).toBe(true);
    expect(open.some((line) => line.kind === "image")).toBe(true);
  });

  it.each([
    { name: "空", payload: {}, text: "  ⎿  (出力なし)" },
    { name: "空白だけの行", payload: { content: "\n  \n\t\n" }, text: "  ⎿  (出力なし)" },
    // cross-product: src/front/lib/conversation/lines.ts:134 が失敗の前置きとツール名と対象を同じ式で並べる
    { name: "失敗した空", payload: { is_error: true }, text: "  ⎿  失敗 (出力なし)" },
    {
      name: "切り詰められた空白だけの行",
      payload: { content: " \n \n", truncated: true },
      text: "  ⎿  (出力なし)  出力の一部は保存されていません",
    },
    {
      name: "1 枚も保存できなかった画像",
      payload: { omitted_images: 2 },
      text: "  ⎿  (出力なし)  画像 2 件は保存できなかったため表示できません",
    },
    {
      name: "空で実行の行に続かない",
      payload: {},
      source: { use: bash, follows: false },
      text: "  ⎿  (出力なし・Bash(vp test --run))",
    },
    // cross-product: src/front/lib/conversation/lines.ts:134 が失敗の前置きとツール名と対象を同じ式で並べる
    {
      name: "失敗した空で実行の行に続かない",
      payload: { is_error: true },
      source: { use: bash, follows: false },
      text: "  ⎿  失敗 (出力なし・Bash(vp test --run))",
    },
    {
      name: "空で実行の行に続く",
      payload: {},
      source: { use: bash, follows: true },
      text: "  ⎿  (出力なし)",
    },
    {
      name: "空で対応する実行の記録が無い",
      payload: {},
      source: { follows: false },
      text: "  ⎿  (出力なし)",
    },
    {
      name: "切り詰められた空白だけの行で実行の行に続かない",
      payload: { content: " \n \n", truncated: true },
      source: { use: bash, follows: false },
      text: "  ⎿  (出力なし・Bash(vp test --run))  出力の一部は保存されていません",
    },
  ])(
    "表示する本文も画像も無い結果が $name なら、開閉しない 1 行だけを出す",
    ({ payload, source, text }) => {
      expect(eventLines(result(4, payload), "c1", "/project", true, source)).toEqual([
        { kind: "tool", text, seq: 4, band: "ai" },
      ]);
    },
  );
  it.each([
    { name: "本文の行", payload: { content: "一\n\n二\n三\n" }, source: undefined, count: "3 行" },
    {
      name: "本文と画像",
      payload: { content: "撮った", images: [{ id: "a", media_type: "image/png" }] },
      source: undefined,
      count: "1 行・画像 1 件",
    },
    {
      name: "画像だけ",
      payload: { content: "\n", images: [{ id: "a", media_type: "image/png" }] },
      source: undefined,
      count: "画像 1 件",
    },
    {
      name: "失敗",
      payload: { content: "一\n二", is_error: true },
      source: undefined,
      count: "2 行・失敗",
    },
    {
      name: "実行の行に続かない",
      payload: { content: "一" },
      source: { use: bash, follows: false },
      count: "1 行・Bash(vp test --run)",
    },
    {
      name: "実行の行に続く",
      payload: { content: "一" },
      source: { use: bash, follows: true },
      count: "1 行",
    },
    {
      name: "対応する実行の記録が無い",
      payload: { content: "一" },
      source: { follows: false },
      count: "1 行",
    },
  ])("結果が $name のとき、要約に「$count」を出す", ({ payload, source, count }) => {
    const lines = (open: boolean) => eventLines(result(4, payload), "c1", "/project", open, source);
    expect(lines(false)).toEqual([
      { kind: "tool", text: `  ▸ 結果を表示 (${count})`, seq: 4, id: "result:4", band: "ai" },
    ]);
    expect(lines(true)[0]).toEqual({
      kind: "tool",
      text: `  ▾ 結果を隠す (${count})`,
      seq: 4,
      id: "result:4",
      band: "ai",
    });
  });
  it("（US-014）開いた結果は空白だけの行を詰め、本文の字下げと保存した本文の行番号を保つ", () => {
    expect(
      eventLines(
        result(4, { content: "\n  RUN 会話のテスト\n\n    ✓ 会話を開く\n   \n1 passed\n" }),
        "c1",
        "/project",
        true,
      ),
    ).toEqual([
      { kind: "tool", text: "  ▾ 結果を隠す (3 行)", seq: 4, id: "result:4", band: "ai" },
      { kind: "tool", text: "  ⎿    RUN 会話のテスト", seq: 4, seqLine: 1, band: "ai" },
      { kind: "tool", text: "         ✓ 会話を開く", seq: 4, seqLine: 3, band: "ai" },
      { kind: "tool", text: "     1 passed", seq: 4, seqLine: 5, band: "ai" },
    ]);
  });
  it("CRLF で区切られた結果を開くと、行末の CR を出さずに行を分ける", () => {
    expect(
      eventLines(result(4, { content: "一\r\n二\r\n三\r\n\r\n" }), "c1", "/project", true),
    ).toEqual([
      { kind: "tool", text: "  ▾ 結果を隠す (3 行)", seq: 4, id: "result:4", band: "ai" },
      { kind: "tool", text: "  ⎿  一", seq: 4, seqLine: 0, band: "ai" },
      { kind: "tool", text: "     二", seq: 4, seqLine: 1, band: "ai" },
      { kind: "tool", text: "     三", seq: 4, seqLine: 2, band: "ai" },
    ]);
  });
  it("単独の CR は改行にせず、保存した行数と開いた本文の行数が一致する", () => {
    const content = "a\rb\r\nc";
    const stored = toolResultLineCount(content);
    expect(stored).toBe(2);
    expect(
      eventLines(result(4, { content: undefined, lines: stored }), "c1", "/project", false),
    ).toEqual([
      { kind: "tool", text: "  ▸ 結果を表示 (2 行)", seq: 4, id: "result:4", band: "ai" },
    ]);
    expect(eventLines(result(4, { content, lines: stored }), "c1", "/project", true)).toEqual([
      { kind: "tool", text: "  ▾ 結果を隠す (2 行)", seq: 4, id: "result:4", band: "ai" },
      { kind: "tool", text: "  ⎿  a\rb", seq: 4, seqLine: 0, band: "ai" },
      { kind: "tool", text: "     c", seq: 4, seqLine: 1, band: "ai" },
    ]);
  });
  it("切り詰められた結果を開くと、本文の後に保存されていない旨を出す", () => {
    expect(
      eventLines(result(4, { content: "一\n二", truncated: true }), "c1", "/project", true),
    ).toEqual([
      { kind: "tool", text: "  ▾ 結果を隠す (2 行)", seq: 4, id: "result:4", band: "ai" },
      { kind: "tool", text: "  ⎿  一", seq: 4, seqLine: 0, band: "ai" },
      { kind: "tool", text: "     二", seq: 4, seqLine: 1, band: "ai" },
      { kind: "tool", text: "     出力の一部は保存されていません", seq: 4, band: "ai" },
    ]);
  });
  it("（US-014）Agent と Task の結果の本文は、「⎿」と字下げを付けずに Markdown の行で出し、中の空行を残し、ほかのツールと実行の記録が無い結果は記号のまま空白の行を詰めて出す", () => {
    const launched = (name: string) =>
      event(3, {
        type: "tool_use",
        payload: {
          tool_use_id: "t",
          name,
          input: { description: "調べる", prompt: "調べて" },
          parent_tool_use_id: null,
        },
      }) as Extract<Event, { type: "tool_use" }>;
    const opened = (source: ResultSource) =>
      eventLines(
        result(4, { content: "\n## 報告\n\n    字下げ\n- 項目\n  \n", truncated: true }),
        "c1",
        "/project",
        true,
        source,
      );
    const summary = {
      kind: "tool",
      text: "  ▾ 結果を隠す (3 行)",
      seq: 4,
      id: "result:4",
      band: "ai",
    };
    const truncation = {
      kind: "tool",
      text: "     出力の一部は保存されていません",
      seq: 4,
      band: "ai",
    };
    const report = [
      summary,
      { kind: "text", text: "## 報告", seq: 4, seqLine: 1, markdown: true, band: "ai" },
      { kind: "text", text: "", seq: 4, seqLine: 2, markdown: true, band: "ai" },
      { kind: "text", text: "    字下げ", seq: 4, seqLine: 3, markdown: true, band: "ai" },
      { kind: "text", text: "- 項目", seq: 4, seqLine: 4, markdown: true, band: "ai" },
      truncation,
    ];
    const plain = [
      summary,
      { kind: "tool", text: "  ⎿  ## 報告", seq: 4, seqLine: 1, band: "ai" },
      { kind: "tool", text: "         字下げ", seq: 4, seqLine: 3, band: "ai" },
      { kind: "tool", text: "     - 項目", seq: 4, seqLine: 4, band: "ai" },
      truncation,
    ];

    expect({
      agent: opened({ use: launched("Agent"), follows: true }),
      task: opened({ use: launched("Task"), follows: true }),
      bash: opened({ use: bash, follows: true }),
      unknown: opened({ follows: true }),
    }).toEqual({ agent: report, task: report, bash: plain, unknown: plain });
  });
  it.each([
    {
      name: "文と保存できた画像と保存できなかった画像",
      content: "Took a screenshot.",
      images: ["01J0000000000000000000000A", "01J0000000000000000000000B"],
      omitted: 1,
      expected: [
        {
          kind: "tool",
          text: "  ▾ 結果を隠す (1 行・画像 2 件)",
          seq: 5,
          id: "result:5",
          band: "ai",
        },
        { kind: "tool", text: "  ⎿  Took a screenshot.", seq: 5, seqLine: 0, band: "ai" },
        {
          kind: "image",
          text: "     画像 1 / 2",
          seq: 5,
          band: "ai",
          image: {
            url: "/api/conversations/c1/images/01J0000000000000000000000A",
            alt: "画像 1 / 2",
          },
        },
        {
          kind: "image",
          text: "     画像 2 / 2",
          seq: 5,
          band: "ai",
          image: {
            url: "/api/conversations/c1/images/01J0000000000000000000000B",
            alt: "画像 2 / 2",
          },
        },
        {
          kind: "tool",
          text: "     画像 1 件は保存できなかったため表示できません",
          seq: 5,
          band: "ai",
        },
      ],
    },
    {
      name: "文が無く保存できた画像",
      content: "",
      images: ["01J0000000000000000000000A"],
      omitted: 0,
      expected: [
        {
          kind: "tool",
          text: "  ▾ 結果を隠す (画像 1 件)",
          seq: 5,
          id: "result:5",
          band: "ai",
        },
        {
          kind: "image",
          text: "  ⎿  画像 1 / 1",
          seq: 5,
          band: "ai",
          image: {
            url: "/api/conversations/c1/images/01J0000000000000000000000A",
            alt: "画像 1 / 1",
          },
        },
      ],
    },
  ])(
    "画像を含む結果が $name のとき、開くと本文の後に画像の行を並べる",
    ({ content, images, omitted, expected }) => {
      const value = result(5, {
        content,
        ...(images.length ? { images: images.map((id) => ({ id, media_type: "image/png" })) } : {}),
        ...(omitted ? { omitted_images: omitted } : {}),
      });
      expect(eventLines(value, "c1", "/project", true)).toEqual(expected);
      expect(eventLines(value, "c1", "/project")).toEqual([
        { ...expected[0], text: expected[0].text.replace("▾ 結果を隠す", "▸ 結果を表示") },
      ]);
    },
  );
  it.each([
    {
      issues: [12],
      text: "issue #12 を作ったので、この会話を閉じました。続きを送ると再開します",
    },
    {
      issues: [12, 13],
      text: "issue #12、#13 を作ったので、この会話を閉じました。続きを送ると再開します",
    },
  ])("（US-084）issue $issues を作って自動で閉じた記録は、区切りの行で出す", ({ issues, text }) => {
    expect(
      eventLines(event(9, { type: "auto_closed", payload: { issues } }), "c1", "/project"),
    ).toEqual([{ kind: "separator", text, seq: 9 }]);
  });
  it("US-073: 質問の書き直しを頼んだ文は、開発者の発言として出さずに区切りの行で出す", () => {
    const request = event(9, {
      type: "user_message",
      payload: {
        text: "次の質問は…\n\n- 表の書式",
        images: [],
        origin: "question_rewrite",
        question_ids: ["q1"],
      },
    });
    expect(eventLines(request, "c1", "/project")).toEqual([
      { kind: "separator", text: "質問の書き直しを頼みました", seq: 9 },
    ]);
  });
});

it.each([
  {
    type: "agent_changed",
    payload: { from: "codex", to: "dsh", to_api_provider: "spark" },
    text: "エージェントを DeepSeek Harness (DGX Spark) に切り替えました",
  },
  {
    type: "api_provider_changed",
    payload: { from: "spark", to: "ollama-cloud" },
    text: "API プロバイダーを Ollama Cloud に切り替えました",
  },
  {
    type: "session_restarted",
    payload: { from_cwd: "/a", to_cwd: "/b" },
    text: "作業場所が変わったので、DeepSeek Harness の新しい会話で続けます。直近の発言を引き継ぎます。",
  },
] as const)("$type を会話の区切りで示す", ({ type, payload, text }) => {
  expect(eventLines(event(1, { type, payload }), "c", "/b")).toEqual([
    { kind: "separator", text, seq: 1 },
  ]);
});

describe("発言の札と帯の持ち主", () => {
  it("開発者と AI の発言には札の行を置かず帯の持ち主を行に持たせ、mantra と定期タスクの発言にだけ札の行を置く", () => {
    const developer = eventLines(
      event(1, {
        type: "user_message",
        payload: { text: "指示", images: [], origin: "developer" },
      }),
      "c1",
      "/project",
    );
    const ai = eventLines(
      event(2, {
        type: "assistant_text",
        payload: { text: "回答", parent_tool_use_id: null },
      }),
      "c1",
      "/project",
    );
    const mantra = eventLines(
      event(3, {
        type: "user_message",
        payload: { text: "依頼", images: [], origin: "delegation" },
      }),
      "c1",
      "/project",
    );
    const schedule = eventLines(
      event(4, {
        type: "user_message",
        payload: { text: "定時", images: [], origin: "schedule" },
      }),
      "c1",
      "/project",
    );
    expect({
      developer: developer.map(({ kind, text, band }) => ({ kind, text, band })),
      ai: ai.map(({ kind, text, band }) => ({ kind, text, band })),
      mantra: mantra.map(({ kind, text, band }) => ({ kind, text, band })),
      schedule: schedule.map(({ kind, text, band }) => ({ kind, text, band })),
    }).toEqual({
      developer: [{ kind: "text", text: "指示", band: "you" }],
      ai: [{ kind: "text", text: "回答", band: "ai" }],
      mantra: [
        { kind: "speaker", text: "mantra", band: undefined },
        { kind: "text", text: "依頼", band: "you" },
      ],
      schedule: [
        { kind: "speaker", text: "定期タスク", band: undefined },
        { kind: "text", text: "定時", band: "you" },
      ],
    });
  });

  it("選択式の質問の文と選択肢の行は AI の帯を持ち、回答をまとめて送る行と質問をキャンセルする行は帯を持たない", () => {
    const question = event(2, {
      type: "question",
      payload: {
        request_id: "q",
        questions: [
          {
            question: "Q1",
            header: "",
            multi_select: true,
            options: [{ label: "A", description: "" }],
          },
          {
            question: "Q2",
            header: "",
            multi_select: true,
            options: [{ label: "B", description: "" }],
          },
        ],
      },
    }) as Extract<Event, { type: "question" }>;
    const lines = questionDisplayLines(question, {}, "pending");
    expect(
      lines
        .filter((line) => line.kind === "ask" || line.kind === "menu")
        .map(({ kind, text, band }) => ({ kind, text, band })),
    ).toEqual([
      { kind: "ask", text: "Q1. Q1", band: "ai" },
      { kind: "menu", text: "A. A", band: "ai" },
      { kind: "menu", text: "選択肢にない (自由に書く)", band: "ai" },
      { kind: "ask", text: "Q2. Q2", band: "ai" },
      { kind: "menu", text: "A. B", band: "ai" },
      { kind: "menu", text: "選択肢にない (自由に書く)", band: "ai" },
      {
        kind: "menu",
        text: "回答をまとめて送る (0 / 2 件)  答えていない質問が 2 件ある",
        band: undefined,
      },
      { kind: "menu", text: "質問をキャンセル", band: undefined },
    ]);
  });
});

describe("アプリが送った最初の指示", () => {
  it.each([
    ["AI が作った会話", "delegation"],
    ["設計の完了から始まった実装の会話", "implementation"],
  ] as const)(
    "%s の最初の指示は「mantra」の札の下に全文を並べ、本文を Markdown として整える",
    (_name, origin) => {
      const lines = eventLines(
        event(1, {
          type: "user_message",
          payload: {
            text: "予約の取消期限を実装してください。\n設計書　docs/design/booking.md\n実装スキル　api-build",
            images: [],
            origin,
          },
        }),
        "c1",
        "/project",
      );
      expect(lines).toEqual([
        { kind: "speaker", text: "mantra", seq: 1 },
        {
          kind: "text",
          text: "予約の取消期限を実装してください。",
          seq: 1,
          seqLine: 0,
          markdown: true,
          band: "you",
        },
        {
          kind: "text",
          text: "設計書　docs/design/booking.md",
          seq: 1,
          seqLine: 1,
          markdown: true,
          band: "you",
        },
        {
          kind: "text",
          text: "実装スキル　api-build",
          seq: 1,
          seqLine: 2,
          markdown: true,
          band: "you",
        },
      ]);
    },
  );

  it("コマンドを止めたことを伝える発言は「mantra」の札と本文を出し、本文を Markdown として整える", () => {
    const lines = eventLines(
      event(1, {
        type: "user_message",
        payload: {
          text: "バックグラウンドのコマンドを止めました。",
          images: [],
          origin: "command_stopped",
        },
      }),
      "c1",
      "/project",
    );
    expect(lines).toEqual([
      { kind: "speaker", text: "mantra", seq: 1 },
      {
        kind: "text",
        text: "バックグラウンドのコマンドを止めました。",
        seq: 1,
        seqLine: 0,
        markdown: true,
        band: "you",
      },
    ]);
  });
});

describe("回答の画像", () => {
  it("送った回答の画像は、質問の順と添えた順に「あなた」のまとまりへ並べる", () => {
    expect(
      eventLines(
        event(5, {
          type: "answer",
          payload: {
            request_id: "q",
            as_message: false,
            answers: {
              "0": { choices: ["A"], text: "補足", images: ["img-a", "img-b"] },
              "1": { choices: [], text: null, images: ["img-c"] },
            },
          },
        }),
        "c1",
        "/project",
      ),
    ).toEqual([
      { kind: "text", text: "Q1: A: 補足", seq: 5, seqLine: 0, band: "you" },
      { kind: "text", text: "Q2: (画像 1 枚)", seq: 5, seqLine: 1, band: "you" },
      {
        kind: "image",
        text: "画像 1 / 3",
        seq: 5,
        band: "you",
        image: { url: "/api/conversations/c1/images/img-a", alt: "画像 1 / 3" },
      },
      {
        kind: "image",
        text: "画像 2 / 3",
        seq: 5,
        band: "you",
        image: { url: "/api/conversations/c1/images/img-b", alt: "画像 2 / 3" },
      },
      {
        kind: "image",
        text: "画像 3 / 3",
        seq: 5,
        band: "you",
        image: { url: "/api/conversations/c1/images/img-c", alt: "画像 3 / 3" },
      },
    ]);
  });

  it("画像だけの回答は送った回答の行を Q1: (画像 <n> 枚) にする", () => {
    expect(
      eventLines(
        event(5, {
          type: "answer",
          payload: {
            request_id: "q",
            as_message: false,
            answers: { "0": { choices: [], text: null, images: ["img-a"] } },
          },
        }),
        "c1",
        "/project",
      ),
    ).toEqual([
      { kind: "text", text: "Q1: (画像 1 枚)", seq: 5, seqLine: 0, band: "you" },
      {
        kind: "image",
        text: "画像 1 / 1",
        seq: 5,
        band: "you",
        image: { url: "/api/conversations/c1/images/img-a", alt: "画像 1 / 1" },
      },
    ]);
  });

  const questionEvent = (options: { label: string }[] = []) =>
    event(2, {
      type: "question",
      payload: {
        request_id: "q",
        questions: [
          {
            question: "質問",
            header: "",
            multi_select: false,
            options: options.map(({ label }) => ({ label, description: "" })),
          },
        ],
      },
    }) as Extract<Event, { type: "question" }>;

  it("送る前の回答の画像は質問の区画の回答の下に並び、Enter でその質問の画像をモーダルに出す", () => {
    const opened: { urls: readonly string[]; index: number }[] = [];
    const lines = questionDisplayLines(
      questionEvent(),
      { "0": { choices: [], text: "文", images: ["img-a", "img-b"] } },
      "pending",
      "c1",
      (urls, index) => opened.push({ urls, index }),
    );
    expect(
      lines
        .filter((line) => line.kind === "text" || line.kind === "image")
        .map(({ kind, text, image }) => ({ kind, text, image })),
    ).toEqual([
      { kind: "text", text: "→ あなたの回答 (まだ送っていない)", image: undefined },
      {
        kind: "image",
        text: "画像 1 / 2",
        image: { url: "/api/conversations/c1/images/img-a", alt: "画像 1 / 2" },
      },
      {
        kind: "image",
        text: "画像 2 / 2",
        image: { url: "/api/conversations/c1/images/img-b", alt: "画像 2 / 2" },
      },
    ]);
    expect(lines.find((line) => line.action === "conversation.answer.0")?.cols).toEqual([
      "回答を書く",
      "文",
    ]);
    void lines.find((line) => line.text === "画像 2 / 2")?.open?.();
    expect(opened).toEqual([
      {
        urls: ["/api/conversations/c1/images/img-a", "/api/conversations/c1/images/img-b"],
        index: 1,
      },
    ]);
  });

  it.each([
    { options: [], label: "回答を書く", guide: "入力欄が開く" },
    {
      options: [{ label: "A" }],
      label: "選択肢にない (自由に書く)",
      guide: "選ぶと入力欄が開く",
    },
  ])(
    "$label の行の説明は、送る前の回答に書いた文を改行から空白 1 つに置き換えて全文を出し、質問の下には文を重ねない",
    ({ options, label }) => {
      const long = "あ".repeat(200);
      const written = `  一行目\n二行目\r\n三行目\r${long}  `;
      const lines = questionDisplayLines(
        questionEvent(options),
        { "0": { choices: [], text: written } },
        "pending",
      );
      expect({
        text: lines.find((line) => line.action === "conversation.answer.0")?.text,
        description: lines.find((line) => line.action === "conversation.answer.0")?.cols?.[1],
        answer: lines.filter((line) => line.text.includes("あなたの回答")),
      }).toEqual({
        text: label,
        description: `一行目 二行目 三行目 ${long}`,
        answer: [],
      });
    },
  );

  it.each([
    { options: [], label: "回答を書く", guide: "入力欄が開く" },
    {
      options: [{ label: "A" }],
      label: "選択肢にない (自由に書く)",
      guide: "選ぶと入力欄が開く",
    },
  ])(
    "$label の行の説明は、送る前の回答の文が空か空白だけなら案内のままにする",
    ({ options, label, guide }) => {
      const lines = questionDisplayLines(
        questionEvent(options),
        { "0": { choices: [], text: " \t\n\r\n " } },
        "pending",
      );
      expect({
        text: lines.find((line) => line.action === "conversation.answer.0")?.text,
        description: lines.find((line) => line.action === "conversation.answer.0")?.cols?.[1],
      }).toEqual({ text: label, description: guide });
    },
  );

  it("文が空で画像だけの回答は、まだ送っていない回答の文を短く出して画像を並べる", () => {
    const lines = questionDisplayLines(
      questionEvent(),
      { "0": { choices: [], text: null, images: ["img-a"] } },
      "pending",
      "c1",
    );
    expect(
      lines
        .filter((line) => line.kind === "text" || line.kind === "image")
        .map(({ kind, text }) => ({ kind, text })),
    ).toEqual([
      { kind: "text", text: "→ あなたの回答 (まだ送っていない)" },
      { kind: "image", text: "画像 1 / 1" },
    ]);
  });

  it("回答済みの質問の区画には画像を残さず、文の回答だけを出す", () => {
    const lines = questionDisplayLines(
      questionEvent(),
      { "0": { choices: [], text: null, images: ["img-a"] } },
      "answered",
      "c1",
    );
    expect(lines.some((line) => line.kind === "image")).toBe(false);
    expect(lines.some((line) => line.kind === "text")).toBe(false);
    const withText = questionDisplayLines(
      questionEvent(),
      { "0": { choices: [], text: "文", images: ["img-a"] } },
      "answered",
      "c1",
    );
    expect(
      withText
        .filter((line) => line.kind === "text" || line.kind === "image")
        .map(({ kind, text }) => ({ kind, text })),
    ).toEqual([{ kind: "text", text: "→ あなたの回答: 文" }]);
  });
});

describe("質問と選択肢の画像", () => {
  const asked = (
    question: string,
    options: {
      label: string;
      description?: string;
      images?: string[];
    }[],
    images?: string[],
  ) =>
    event(2, {
      type: "question",
      payload: {
        request_id: "q",
        source: "ask_developer",
        questions: [
          {
            question,
            header: "",
            multi_select: false,
            options: options.map((option) => ({
              label: option.label,
              description: option.description ?? "",
              ...(option.images ? { images: option.images } : {}),
            })),
            ...(images ? { images } : {}),
          },
        ],
      },
    }) as Extract<Event, { type: "question" }>;

  it("質問全体の画像は質問の文の最後の行の下に読み込みの URL で付け、data: と file: は並びに出さない", () => {
    const opened: {
      urls: readonly string[];
      index: number;
      descriptions?: readonly (string | undefined)[];
    }[] = [];
    const question = asked(
      "質問\n続きの文",
      [],
      [
        "/tmp/q.png",
        "~/q.png",
        "docs/q.png",
        "https://example.com/q.png",
        "data:image/png;base64,AAAA",
        "file:///tmp/q.png",
      ],
    );
    const lines = questionDisplayLines(question, {}, "pending", "c1", (urls, index, descriptions) =>
      opened.push({ urls, index, ...(descriptions === undefined ? {} : { descriptions }) }),
    );
    expect(
      lines.map(({ kind, text, questionImages, open }) => ({
        kind,
        text,
        questionImages,
        hasOpen: open !== undefined,
      })),
    ).toEqual([
      { kind: "ask", text: "Q1. 質問", questionImages: undefined, hasOpen: true },
      {
        kind: "text",
        text: "続きの文",
        questionImages: {
          images: [
            { url: "/api/local-images?path=%2Ftmp%2Fq.png", alt: "質問の画像 1 / 4" },
            { url: "/api/local-images?path=~%2Fq.png", alt: "質問の画像 2 / 4" },
            {
              url: "/api/conversations/c1/files/image?path=docs%2Fq.png",
              alt: "質問の画像 3 / 4",
            },
            { url: "https://example.com/q.png", alt: "質問の画像 4 / 4" },
          ],
        },
        hasOpen: true,
      },
      { kind: "menu", text: "回答を書く", questionImages: undefined, hasOpen: false },
      { kind: "menu", text: "質問をキャンセル", questionImages: undefined, hasOpen: false },
    ]);
    void lines[0]!.open?.();
    void lines[1]!.open?.();
    expect(opened).toEqual([
      {
        urls: [
          "/api/local-images?path=%2Ftmp%2Fq.png",
          "/api/local-images?path=~%2Fq.png",
          "/api/conversations/c1/files/image?path=docs%2Fq.png",
          "https://example.com/q.png",
        ],
        index: 0,
      },
      {
        urls: [
          "/api/local-images?path=%2Ftmp%2Fq.png",
          "/api/local-images?path=~%2Fq.png",
          "/api/conversations/c1/files/image?path=docs%2Fq.png",
          "https://example.com/q.png",
        ],
        index: 0,
      },
    ]);

    const onlyUnreadable = questionDisplayLines(
      asked("質問", [], ["data:image/png;base64,AAAA", "file:///tmp/q.png"]),
      {},
      "pending",
      "c1",
      (urls, index, descriptions) =>
        opened.push({ urls, index, ...(descriptions === undefined ? {} : { descriptions }) }),
    );
    expect(
      onlyUnreadable.map(({ kind, text, questionImages, open }) => ({
        kind,
        text,
        questionImages,
        hasOpen: open !== undefined,
      })),
    ).toEqual([
      { kind: "ask", text: "Q1. 質問", questionImages: undefined, hasOpen: false },
      { kind: "menu", text: "回答を書く", questionImages: undefined, hasOpen: false },
      { kind: "menu", text: "質問をキャンセル", questionImages: undefined, hasOpen: false },
    ]);
  });

  it("選択肢の画像はその選択肢の行の下に案の記号で付け、画像がない選択肢には付けず、Enter の動きは選択肢のままにする", () => {
    const question = asked(
      "質問",
      [
        { label: "A", description: "案 A", images: ["/tmp/a.png", "https://example.com/a.webm"] },
        { label: "B", description: "案 B" },
        { label: "C", description: "案 C", images: ["docs/c.png"] },
      ],
      ["https://example.com/q.webm"],
    );
    const lines = questionDisplayLines(question, {}, "pending", "c1", () => {});
    expect(
      lines.map(({ kind, text, action, questionImages, open, openQuestionImages }) => ({
        kind,
        text,
        action,
        questionImages,
        hasOpen: open !== undefined,
        hasOpenQuestionImages: openQuestionImages !== undefined,
      })),
    ).toEqual([
      {
        kind: "ask",
        text: "Q1. 質問",
        action: undefined,
        questionImages: {
          images: [{ url: "https://example.com/q.webm", alt: "質問の画像 1 / 1" }],
        },
        hasOpen: true,
        hasOpenQuestionImages: true,
      },
      {
        kind: "menu",
        text: "A. A",
        action: "conversation.choice.0.0",
        questionImages: {
          images: [
            {
              url: "/api/local-images?path=%2Ftmp%2Fa.png",
              alt: "案 A の画像 1 / 2",
              description: "案 A",
            },
            {
              url: "https://example.com/a.webm",
              alt: "案 A の画像 2 / 2",
              description: "案 A",
            },
          ],
          optionImages: [
            {
              url: "/api/local-images?path=%2Ftmp%2Fa.png",
              alt: "案 A の画像 1 / 2",
              description: "案 A",
            },
            {
              url: "https://example.com/a.webm",
              alt: "案 A の画像 2 / 2",
              description: "案 A",
            },
            {
              url: "/api/conversations/c1/files/image?path=docs%2Fc.png",
              alt: "案 C の画像 1 / 1",
              description: "案 C",
            },
          ],
        },
        hasOpen: false,
        hasOpenQuestionImages: true,
      },
      {
        kind: "menu",
        text: "B. B",
        action: "conversation.choice.0.1",
        questionImages: undefined,
        hasOpen: false,
        hasOpenQuestionImages: false,
      },
      {
        kind: "menu",
        text: "C. C",
        action: "conversation.choice.0.2",
        questionImages: {
          images: [
            {
              url: "/api/conversations/c1/files/image?path=docs%2Fc.png",
              alt: "案 C の画像 1 / 1",
              description: "案 C",
            },
          ],
          optionImages: [
            {
              url: "/api/local-images?path=%2Ftmp%2Fa.png",
              alt: "案 A の画像 1 / 2",
              description: "案 A",
            },
            {
              url: "https://example.com/a.webm",
              alt: "案 A の画像 2 / 2",
              description: "案 A",
            },
            {
              url: "/api/conversations/c1/files/image?path=docs%2Fc.png",
              alt: "案 C の画像 1 / 1",
              description: "案 C",
            },
          ],
          last: true,
        },
        hasOpen: false,
        hasOpenQuestionImages: true,
      },
      {
        kind: "menu",
        text: "選択肢にない (自由に書く)",
        action: "conversation.answer.0",
        questionImages: undefined,
        hasOpen: false,
        hasOpenQuestionImages: false,
      },
      {
        kind: "menu",
        text: "質問をキャンセル",
        action: "conversation.question.cancel",
        questionImages: undefined,
        hasOpen: false,
        hasOpenQuestionImages: false,
      },
    ]);
  });

  it("質問の文の複数行すべてに openQuestionImages を付け、呼ぶと質問全体の画像だけを説明文なしで先頭から開く", () => {
    const opened: {
      urls: readonly string[];
      index: number;
      descriptions?: readonly (string | undefined)[];
    }[] = [];
    const lines = questionDisplayLines(
      asked(
        "質問\n続きの文",
        [{ label: "A", description: "案 A", images: ["/tmp/a.png"] }],
        ["/tmp/q1.png", "/tmp/q2.png"],
      ),
      {},
      "pending",
      "c1",
      (urls, index, descriptions) =>
        opened.push({ urls, index, ...(descriptions === undefined ? {} : { descriptions }) }),
    );
    const questionLines = lines.filter((line) => line.kind === "ask" || line.text === "続きの文");
    expect(questionLines.map((line) => line.openQuestionImages !== undefined)).toEqual([
      true,
      true,
    ]);
    for (const line of questionLines) line.openQuestionImages?.();
    expect(opened).toEqual([
      {
        urls: ["/api/local-images?path=%2Ftmp%2Fq1.png", "/api/local-images?path=%2Ftmp%2Fq2.png"],
        index: 0,
      },
      {
        urls: ["/api/local-images?path=%2Ftmp%2Fq1.png", "/api/local-images?path=%2Ftmp%2Fq2.png"],
        index: 0,
      },
    ]);
  });

  it("選択肢の行の openQuestionImages はその問いの選択肢の画像すべてを選択肢の順に説明文つきで開き、その選択肢の最初の読み込めた画像から始め、読み込めなかった画像と外部の動画と data: と file: は並べず、その選択肢に読み込めた画像が無ければ開かない", () => {
    const opened: {
      urls: readonly string[];
      index: number;
      descriptions?: readonly (string | undefined)[];
    }[] = [];
    markQuestionImageFailed("/api/local-images?path=%2Ftmp%2Ffailed.png");
    markQuestionImageFailed("/api/local-images?path=%2Ftmp%2Ffailed-only.png");
    const question = asked(
      "質問",
      [
        {
          label: "A",
          description: "案 A の説明",
          images: [
            "/tmp/a1.png",
            "data:image/png;base64,AAAA",
            "file:///tmp/a.png",
            "/tmp/failed.png",
            "https://example.com/a.webm",
            "/tmp/a2.png",
          ],
        },
        { label: "B", description: "案 B の説明", images: ["/tmp/b1.png"] },
        { label: "C", description: "   ", images: ["/tmp/c1.png"] },
        { label: "D", description: "", images: ["/tmp/d1.png"] },
        { label: "E", description: "案 E の説明", images: ["/tmp/failed-only.png"] },
        { label: "F", description: "案 F の説明" },
      ],
      ["/tmp/q.png"],
    );
    const lines = questionDisplayLines(question, {}, "pending", "c1", (urls, index, descriptions) =>
      opened.push({ urls, index, ...(descriptions === undefined ? {} : { descriptions }) }),
    );
    for (const text of ["A. A", "B. B", "C. C", "D. D", "E. E", "F. F"])
      lines.find((line) => line.text === text)!.openQuestionImages?.();
    const urls = [
      "/api/local-images?path=%2Ftmp%2Fa1.png",
      "/api/local-images?path=%2Ftmp%2Fa2.png",
      "/api/local-images?path=%2Ftmp%2Fb1.png",
      "/api/local-images?path=%2Ftmp%2Fc1.png",
      "/api/local-images?path=%2Ftmp%2Fd1.png",
    ];
    const descriptions = ["案 A の説明", "案 A の説明", "案 B の説明", undefined, undefined];
    expect(opened).toEqual([
      { urls, index: 0, descriptions },
      { urls, index: 2, descriptions },
      { urls, index: 3, descriptions },
      { urls, index: 4, descriptions },
    ]);
    expect(lines.find((line) => line.text === "F. F")!.openQuestionImages).toBeUndefined();
    const withoutOpen = questionDisplayLines(question, {}, "pending", "c1");
    expect(
      withoutOpen.filter(
        (line) => line.openQuestionImages !== undefined || line.open !== undefined,
      ),
    ).toEqual([]);
    const noImages = questionDisplayLines(
      asked("質問", [{ label: "A", description: "案 A" }]),
      {},
      "pending",
      "c1",
      () => {},
    );
    expect(noImages.filter((line) => line.openQuestionImages !== undefined)).toEqual([]);
  });

  it("同じ記録に複数の問いがあるとき、選択肢の行の openQuestionImages はその選択肢が属する問いの選択肢の画像だけを選択肢の順に並べる", () => {
    const opened: {
      urls: readonly string[];
      index: number;
      descriptions?: readonly (string | undefined)[];
    }[] = [];
    const question = event(2, {
      type: "question",
      payload: {
        request_id: "q",
        source: "ask_developer",
        questions: [
          {
            question: "問い1",
            header: "",
            multi_select: false,
            options: [
              { label: "A", description: "問1 A", images: ["/tmp/q1a.png"] },
              { label: "B", description: "問1 B", images: ["/tmp/q1b.png"] },
            ],
          },
          {
            question: "問い2",
            header: "",
            multi_select: false,
            options: [
              { label: "A", description: "問2 A", images: ["/tmp/q2a.png"] },
              { label: "B", description: "問2 B", images: ["/tmp/q2b.png"] },
            ],
          },
        ],
      },
    }) as Extract<Event, { type: "question" }>;
    const lines = questionDisplayLines(question, {}, "pending", "c1", (urls, index, descriptions) =>
      opened.push({ urls, index, ...(descriptions === undefined ? {} : { descriptions }) }),
    );
    lines.find((line) => line.group === "question:0:0")!.openQuestionImages?.();
    lines.find((line) => line.group === "question:1:1")!.openQuestionImages?.();
    expect(opened).toEqual([
      {
        urls: [
          "/api/local-images?path=%2Ftmp%2Fq1a.png",
          "/api/local-images?path=%2Ftmp%2Fq1b.png",
        ],
        index: 0,
        descriptions: ["問1 A", "問1 B"],
      },
      {
        urls: [
          "/api/local-images?path=%2Ftmp%2Fq2a.png",
          "/api/local-images?path=%2Ftmp%2Fq2b.png",
        ],
        index: 1,
        descriptions: ["問2 A", "問2 B"],
      },
    ]);
  });

  it("回答済みと打ち切りの質問にも、質問全体と選択肢の画像を同じに付ける", () => {
    const question = asked(
      "質問",
      [{ label: "A", description: "案 A", images: ["/tmp/a.png"] }],
      ["/tmp/q.png"],
    );
    for (const display of ["answered", "retired"] as const) {
      const lines = questionDisplayLines(question, {}, display, "c1", () => {});
      expect(
        lines.map(({ kind, text, questionImages, openQuestionImages }) => ({
          kind,
          text,
          questionImages,
          hasOpenQuestionImages: openQuestionImages !== undefined,
        })),
      ).toEqual([
        {
          kind: "ask",
          text: "Q1. 質問",
          questionImages: {
            images: [{ url: "/api/local-images?path=%2Ftmp%2Fq.png", alt: "質問の画像 1 / 1" }],
          },
          hasOpenQuestionImages: true,
        },
        {
          kind: "menu",
          text: "A. A",
          questionImages: {
            images: [
              {
                url: "/api/local-images?path=%2Ftmp%2Fa.png",
                alt: "案 A の画像 1 / 1",
                description: "案 A",
              },
            ],
            optionImages: [
              {
                url: "/api/local-images?path=%2Ftmp%2Fa.png",
                alt: "案 A の画像 1 / 1",
                description: "案 A",
              },
            ],
            last: true,
          },
          hasOpenQuestionImages: true,
        },
      ]);
    }
  });

  it("質問全体の画像を開くときは外部の動画と読み込めなかった画像を並べない", () => {
    const opened: { urls: readonly string[]; index: number }[] = [];
    const lines = questionDisplayLines(
      asked("質問", [], ["https://example.com/q.webm", "/tmp/q.png"]),
      {},
      "pending",
      "c1",
      (urls, index) => opened.push({ urls, index }),
    );
    void lines[0]!.open?.();
    expect(opened).toEqual([{ urls: ["/api/local-images?path=%2Ftmp%2Fq.png"], index: 0 }]);
  });
});

describe("質問のキャンセル", () => {
  const asked = (questions: Extract<Event, { type: "question" }>["payload"]["questions"]) =>
    event(2, {
      type: "question",
      payload: { request_id: "q", questions },
    }) as Extract<Event, { type: "question" }>;
  const single = { question: "質問", header: "", multi_select: false, options: [] };
  const menus = (
    question: Extract<Event, { type: "question" }>,
    display: "pending" | "answered" | "retired",
  ) =>
    questionDisplayLines(question, {}, display)
      .filter((line) => line.kind === "menu")
      .map(({ action, text }) => ({ action, text }));

  it("2 問以上の未回答の質問の区画には回答をまとめて送るの下に質問をキャンセルを出し、回答済みと打ち切りには出さない", () => {
    const question = asked([single, { ...single, question: "次の質問" }]);
    expect({
      pending: menus(question, "pending"),
      answered: menus(question, "answered"),
      retired: menus(question, "retired"),
    }).toEqual({
      pending: [
        { action: "conversation.answer.0", text: "回答を書く" },
        { action: "conversation.answer.1", text: "回答を書く" },
        {
          action: "conversation.answers.send",
          text: "回答をまとめて送る (0 / 2 件)  答えていない質問が 2 件ある",
        },
        { action: "conversation.question.cancel", text: "質問をキャンセル" },
      ],
      answered: [],
      retired: [],
    });
    expect(
      questionDisplayLines(question, {}, "pending").filter(
        (line) => line.action === "conversation.question.cancel",
      ),
    ).toEqual([
      {
        kind: "menu",
        text: "質問をキャンセル",
        cols: ["質問をキャンセル", "質問をやめて AI を止める"],
        plain: true,
        action: "conversation.question.cancel",
        group: "question-cancel",
        seq: 2,
        danger: true,
        seqLine: 5,
      },
    ]);
  });

  it("1 問だけで複数選べない質問の未回答の区画には回答をまとめて送るを出さず、末尾に質問をキャンセルを出す", () => {
    const question = asked([single]);
    expect(menus(question, "pending")).toEqual([
      { action: "conversation.answer.0", text: "回答を書く" },
      { action: "conversation.question.cancel", text: "質問をキャンセル" },
    ]);
    expect(
      questionDisplayLines(question, {}, "pending").filter(
        (line) => line.action === "conversation.question.cancel",
      ),
    ).toEqual([
      {
        kind: "menu",
        text: "質問をキャンセル",
        cols: ["質問をキャンセル", "質問をやめて AI を止める"],
        plain: true,
        action: "conversation.question.cancel",
        group: "question-cancel",
        seq: 2,
        danger: true,
        seqLine: 2,
      },
    ]);
  });

  it("1 問で複数選べる質問の未回答の区画には回答をまとめて送るを出す", () => {
    const question = asked([{ ...single, multi_select: true }]);
    expect(menus(question, "pending")).toEqual([
      { action: "conversation.answer.0", text: "回答を書く" },
      {
        action: "conversation.answers.send",
        text: "回答をまとめて送る (0 / 1 件)  答えていない質問が 1 件ある",
      },
      { action: "conversation.question.cancel", text: "質問をキャンセル" },
    ]);
  });

  it("質問のキャンセルで止まったときは区切りを「質問をキャンセルしました」にし、通常の停止は「止めました」のままにする", () => {
    expect({
      cancelled: eventLines(
        event(3, { type: "stopped", payload: { reason: "user", question_cancelled: true } }),
        "c1",
        "/project",
      ),
      stopped: eventLines(
        event(3, { type: "stopped", payload: { reason: "user" } }),
        "c1",
        "/project",
      ),
    }).toEqual({
      cancelled: [{ kind: "separator", text: "質問をキャンセルしました", seq: 3 }],
      stopped: [{ kind: "separator", text: "止めました", seq: 3 }],
    });
  });
});

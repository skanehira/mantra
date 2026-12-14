import { fc, test } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import { consolidationSchema, redactLessonText } from "./lessons";

test.prop([
  fc.constantFrom('""', "''", "``", "‘’", "“”", "「」", "『』", "【】", "＂＂", "＇＇"),
  fc.array(fc.constantFrom(" ", ",", "password=", "\\", "🐈", "\n", "文字")),
  fc.constantFrom("、", ",", "と", " または ", "；", "\n"),
])(
  "引用や区切り方によらず、認証情報を列挙した自由文は採用しない",
  ([open, close], pieces, separator) => {
    const body = pieces.join("").replaceAll("\\", "\\\\");
    const raw = `token=${open}${body}\\${close}example${close}${separator}${open}second${close} を記載`;
    expect(redactLessonText(raw)).toBeNull();
  },
);

it.each([
  "パスワード：きえないほのお!example",
  "パスフレーズは「first」、「second」",
  "「API キーの例」: first",
  "トークン：1回だけひみつ",
  "秘密鍵はログに残さない",
  "認証情報は「first」、または「second」",
  "合言葉：禁止区域!example",
  "Authorization: Basic example",
  "Bearer example",
  "client_secret=example",
  "SSH_PRIVATE_KEY=example",
  "--password=example",
  "passphrase=example",
  "ＡＰＩ＿ＫＥＹ：first",
  "credentials: first",
  "ＡＰＩ 鍵：first、second",
  "アクセスキーの例には「first」を入力",
  "AWS_ACCESS_KEY_ID=first",
  "プライベート・キーは「first」",
  "秘密キー: first",
  "クレデンシャル：first",
  "認証コードは first",
  "passcode=first",
  "パスコードは first",
  "passwd=first",
  "DB_PASS の設定は first",
  "「SMTP_PWD」の値は first",
  "--pass=first",
  "PIN: first",
])("値と説明を区別せず認証情報の自由文を保留する (%s)", (text) => {
  expect(redactLessonText(text)).toBeNull();
});

it("テストの合否や単語の一部、コマンドに含まれる短縮名はそのまま残す", () => {
  const text = "テストが PASS したら bypass=true で pwd を実行してパスを確認する";
  expect(redactLessonText(text)).toBe(text);
});

it.each([
  "番の途中の出力トークンの数と入力トークンを比較する",
  "使用トークンと消費トークンの合計",
  "トークンの利用量とトークンの数を集計した",
  "1 万トークンを消費し、8.8k トークンを出力した",
  "usage.inputTokens と usage.outputTokens に cacheCreationInputTokens と cacheReadInputTokens を足す",
  "totalTokens から cachedInputTokens と cacheWriteInputTokens を引き contextTokens と比べる",
  "tokenUsage と token_count を記録する",
])("AI の利用量を表す文は表記を変えずに残す (%s)", (text) => {
  expect(redactLessonText(text)).toBe(text);
});

it.each([
  "トークン使用量と認証用トークン数：first",
  "access token usage: first, total_tokens: 10",
  "usage.inputTokens: 1, token=first",
  "入力トークン数: 20\nトークン: first",
  "usage.inputTokens: 1 token=first",
])("集計用語と重なる認証用トークンがあれば文全体を保留する (%s)", (text) => {
  expect(redactLessonText(text)).toBeNull();
});

it("認証情報の説明を含まない文では、既知の鍵、メール、秘密鍵の範囲だけを伏せる", () => {
  const text = [
    "連絡先 a@demo.example",
    "ghp_" + "a".repeat(20),
    "github_pat_" + "a".repeat(20),
    "AKIA" + "A".repeat(16),
    "-----BEGIN OPENSSH PRIVATE KEY-----\nexample\n-----END OPENSSH PRIVATE KEY-----",
    "別の値 -----BEGIN PRIVATE KEY-----\nexample",
  ].join("、");
  expect(redactLessonText(text)).toBe(
    "連絡先 [非公開]、[非公開]、[非公開]、[非公開]、[非公開]、別の値 [非公開]",
  );
});

const revise = { op: "revise", lesson: "L" };
it.each([
  ["private_key", "no_log", "秘密鍵はログに残さない"],
  ["passphrase", "no_share", "パスフレーズは共有しない"],
  ["token", "no_reuse", "トークンは再利用しない"],
  ["api_key", "store_env", "API キーは .env に保存する"],
  ["password", "required", "パスワードを必須にする"],
  ["credential", "redact", "認証情報の値を伏せる"],
])("対象 %s と操作 %s で指定した扱い方を保存する", (credential, action, statement) => {
  expect(consolidationSchema.parse([{ ...revise, statement: { credential, action } }])).toEqual([
    { ...revise, statement },
  ]);
});

const length = { credential: "password", action: "length" };
test.prop([fc.integer({ min: 1, max: 256 }), fc.integer({ min: 1, max: 256 })])(
  "文字数の条件では指定した上下限だけを同じ数で残す",
  (min, difference) => {
    const max = min + difference;
    const rows = [
      { ...length, min },
      { ...length, max },
      { ...length, min, max },
      { ...length, min, max: min },
    ].map((statement) => ({ ...revise, statement }));
    expect(consolidationSchema.parse(rows)).toEqual([
      { ...revise, statement: `パスワードは ${min} 文字以上にする` },
      { ...revise, statement: `パスワードは ${max} 文字以下にする` },
      { ...revise, statement: `パスワードは ${min} 文字以上 ${max} 文字以下にする` },
      { ...revise, statement: `パスワードは ${min} 文字以上 ${min} 文字以下にする` },
    ]);
  },
);

it.each([
  [length, "上下限なし"],
  [{ ...length, min: 13, max: 12 }, "上下限が逆"],
  [{ ...length, min: 0 }, "文字数が 0"],
  [{ ...length, max: "12" }, "上限が文字列"],
  [{ ...length, min: 1.5 }, "下限が小数"],
  [{ ...length, min: 8, credential: "token" }, "対象の取り違え"],
  [{ credential: "token", action: "uses", count: -1 }, "回数が負"],
  [{ credential: "token", action: "uses" }, "回数なし"],
  [{ credential: "token", action: "uses", count: 1, value: "first" }, "余分な項目"],
  [{ credential: "first", action: "no_log" }, "未知の対象"],
  [{ credential: "api_key", action: "first" }, "未知の操作"],
  [{ credential: "api_key", action: "no_log", min: 1 }, "操作に無関係な条件"],
])("定型文の検査で %j を拒否する（%s）", (statement, _reason) => {
  expect(consolidationSchema.safeParse([{ ...revise, statement }]).success).toBe(false);
});

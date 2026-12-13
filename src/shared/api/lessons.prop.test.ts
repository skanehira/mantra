import { fc, test } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import { redactLessonText } from "./lessons";

test.prop([
  fc.constantFrom('""', "''", "``", "‘’", "“”", "「」", "『』"),
  fc.array(fc.constantFrom(" ", ",", "password=", "\\", "🐈", "\n", "文字")),
])("引用中のエスケープと区切り文字がどこにあっても、値を丸ごと伏せる", ([open, close], pieces) => {
  const body = pieces.join("").replaceAll("\\", "\\\\");
  const raw = `token=${open}${body}\\${close}example${close} を記載`;
  expect(redactLessonText(raw)).toBe(`token=${open}[非公開]${close} を記載`);
});

test.prop([
  fc.constantFrom("**", "__", "`", '"'),
  fc.constantFrom('""', "''", "``", "‘’", "“”", "「」", "『』", "【】", "＂＂", "＇＇"),
])("装飾した設定名に引用が隣り合うときは値だけを伏せる", (markup, [open, close]) => {
  const prefix = markup + "パスワード" + markup + open;
  expect(redactLessonText(prefix + "example" + close + " を使う")).toBe(
    prefix + "[非公開]" + close + " を使う",
  );
});

it.each([
  ["Bearer first example", "Bearer [非公開]"],
  ["password=first, second word", "password=[非公開]"],
  ["API キーは`first\\` example", "API キーは`[非公開]"],
  [
    "token=first，‘password’＝‘second word’ を示す",
    "token=[非公開]，‘password’＝‘[非公開]’ を示す",
  ],
  ["Authorization: Basic example", "Authorization: [非公開]"],
  ["``password``=``first ` example`` です", "``password``=``[非公開]`` です"],
  ["password='first'' example' を指定", "password='[非公開]' を指定"],
  ["パスワードは「first「inner」 example」です", "パスワードは「[非公開]」です"],
  ["`password:` `example` を指定", "`password:` `[非公開]` を指定"],
  ["API　キーは【first example】を使う", "API　キーは【[非公開]】を使う"],
  ["トークンは＂example＂と伝えた", "トークンは＂[非公開]＂と伝えた"],
  ["password is “first example” here", "password is “[非公開]” here"],
  [String.raw`{\"password\": \"first example\"}`, String.raw`{\"password\": [非公開]`],
])(
  "会話に含まれた認証情報を引用の終わりか次の設定、分からなければ文末まで伏せる (%s)",
  (text, expected) => {
    expect(redactLessonText(text)).toBe(expected);
  },
);

it.each([
  ["--password=example", "--password=[非公開]"],
  ["token=TEST_SECRET を使う", "token=[非公開] を使う"],
  ["token=first, client_secret=second", "token=[非公開], client_secret=[非公開]"],
  ["**`password`**「example」を設定", "**`password`**「[非公開]」を設定"],
  ["**秘密鍵**: example", "**秘密鍵**: [非公開]"],
  ["`SSH_PRIVATE_KEY`「example」", "`SSH_PRIVATE_KEY`「[非公開]」"],
  ["client_secret=example", "client_secret=[非公開]"],
  ["AWS_SECRET_ACCESS_KEY=example", "AWS_SECRET_ACCESS_KEY=[非公開]"],
  ["パスフレーズは『example』", "パスフレーズは『[非公開]』"],
  ["passphrase=example", "passphrase=[非公開]"],
  ["**パスワード**、「example」", "**パスワード**、「[非公開]」"],
  ["パスワードは、「token」を使う", "パスワードは、「[非公開]」を使う"],
  [
    "パスワードは 12 文字以上とする 「token」＝「example」",
    "パスワードは 12 文字以上とする 「token」＝「[非公開]」",
  ],
  ["パスワード：ないしょです", "パスワード：[非公開]"],
  ["API キー、**token**=example", "API キー、**token**=[非公開]"],
  ["パスワードの設定値は「example」", "パスワードの設定値は「[非公開]」"],
  ["パスワードの値は「example」", "パスワードの値は「[非公開]」"],
  ["API キーの値: example", "API キーの値: [非公開]"],
  ["パスワード欄に「example」を入力した", "パスワード欄に「[非公開]」を入力した"],
  ["トークンとして『example』を使う", "トークンとして『[非公開]』を使う"],
  [
    "パスワードの説明、トークンの入力欄には「外「内」example」を指定し、「保存」を押す",
    "パスワードの説明、トークンの入力欄には「[非公開]」を指定し、「保存」を押す",
  ],
  ["パスワードは、`example`です", "パスワードは、`[非公開]`です"],
  ["トークンは：!値", "トークンは：＊"],
  ["Bearer token-example", "Bearer [非公開]"],
  ["パスワード`first example`を設定", "パスワード`[非公開]`を設定"],
  ["password=example をログに残さない", "password=[非公開] をログに残さない"],
  [
    "token=example。API キーは Git にコミットしない",
    "token=[非公開]。API キーは Git にコミットしない",
  ],
  [
    "token=x、**パスワード**: 「first example」 と設定",
    "token=＊、**パスワード**: 「[非公開]」 と設定",
  ],
  ["__APIキー：__ example", "__APIキー：__ [非公開]"],
  ["API-keyは**仮の値123**です", "API-keyは**[非公開]**です"],
  ["パスワードに「first example」を設定", "パスワードに「[非公開]」を設定"],
  [
    "秘密鍵は -----BEGIN OPENSSH PRIVATE KEY-----\nexample\n-----END OPENSSH PRIVATE KEY-----",
    "秘密鍵は [非公開]",
  ],
  ["鍵は -----BEGIN PRIVATE KEY-----\nexample", "鍵は [非公開]"],
])("明示された設定値や秘密鍵を伏せ、周りの文を残す (%s)", (text, expected) => {
  expect(redactLessonText(text)).toBe(expected);
});

it.each([
  "パスワードは 12 文字以上にする",
  "パスワード: 12 文字以上にする",
  "パスワードは 12 文字以上とし、数字を含める",
  "トークン：1回だけ使ってください",
  "API キー：Git にコミットしないようにする",
  "API キーは Git への登録を禁止する",
  "トークン：1回だけ使う",
  "API キーは Git にコミットしないこと",
  "API キーは Git にコミットしないでください",
  "トークンは1回だけ使う",
  "Bearer token をログに残さない",
  "password is required",
  "パスワードはログに残さない",
  "API キーは .env に書く",
])("秘密の扱い方や条件はそのまま残す (%s)", (text) => {
  expect(redactLessonText(text)).toBe(text);
});

it("依頼文の途中にある別の設定の値は伏せ、引用と代入の中の条件も値として扱う", () => {
  expect(
    redactLessonText(
      "パスワード: 12 文字以上にしてください、トークン欄に「1回だけ使う」、token=1回だけ使用する",
    ),
  ).toBe("パスワード: 12 文字以上にしてください、トークン欄に「[非公開]」、token=[非公開]");
});

it("禁止事項の後に続く設定値は伏せる", () => {
  expect(redactLessonText("API キーは Git にコミットしない。token=example")).toBe(
    "API キーは Git にコミットしない。token=[非公開]",
  );
});

it("コロン後の禁止事項とその後に代入した値を分け、引用された条件は値として伏せる", () => {
  expect(
    redactLessonText(
      "**API キー：** Git にコミットしない。token=example、パスワード：「12 文字以上にする」",
    ),
  ).toBe("**API キー：** Git にコミットしない。token=[非公開]、パスワード：「[非公開]」");
});

it.each([
  "トークンは 1回だけexample",
  "トークン：1回だけexample",
  "トークンは 1回だけ使う「example」",
  "トークンは example を使う",
  "パスワードの設定例では「example」と記載した",
  "パスワードの設定には、 「example」",
  "パスワードの仮設定は、example です",
  "トークンの例として「SecretValue」",
  "パスワードの更新方法に example を使う",
  "トークンは「example」と「example2」",
  "トークンの値は example",
  "パスワード example を使う",
  "**password** example",
  "「秘密鍵」は example を使う",
])("曖昧な値を含む %s は言い換えを求める", (text) => {
  expect(redactLessonText(text)).toBeNull();
});

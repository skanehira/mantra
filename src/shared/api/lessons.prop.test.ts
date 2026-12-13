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
  ["パスワードは first example", "パスワードは [非公開]"],
  [String.raw`{\"password\": \"first example\"}`, String.raw`{\"password\": [非公開]`],
])(
  "会話に含まれた認証情報を引用の終わりか次の設定、分からなければ文末まで伏せる (%s)",
  (text, expected) => {
    expect(redactLessonText(text)).toBe(expected);
  },
);

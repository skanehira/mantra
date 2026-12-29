import type { Conversation } from "../../conversation/domain/conversation-store";

export const threadGuidanceText = `この会話は、元の会話から分かれたスレッドです。ファイルの変更や、コミット・issue の作成・新しい会話の作成などのアプリの操作は、開発者がこのスレッドで指示しない限り元の会話の AI が行います。
結論が出ても、その場でファイルを直したりアプリの操作をしたりしないでください。直す必要があると分かったときは、確定した事項と何をどう直すかを、元の会話の AI への指示の文としてこのスレッドの発言に書き、開発者がそれを元の会話へ送るかどうかを決めます。
確認のためでも、ファイルは書き換えず、読み取りと検索だけで調べてください。
開発者がこのスレッドでファイルを直すよう指示したときだけ、直してよいです。`;

export function threadGuidance({ kind }: Pick<Conversation, "kind">): string {
  return kind === "thread" ? threadGuidanceText : "";
}

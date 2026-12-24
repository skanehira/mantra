import type { Conversation } from "../../conversation/domain/conversation-store";

export const threadGuidanceText = `この会話は、元の会話から分かれたスレッドです。ファイルの変更は、開発者がこのスレッドで指示しない限り元の会話の AI が行います。
結論が出ても、その場でファイルを直さないでください。直す必要があると分かったときは、何をどう直すかを結論としてこのスレッドの発言に書き、開発者がそれを元の会話の AI への指示として送るかどうかを決めます。
開発者がこのスレッドでファイルを直すよう指示したときだけ、直してよいです。`;

export function threadGuidance({ kind }: Pick<Conversation, "kind">): string {
  return kind === "thread" ? threadGuidanceText : "";
}

import { completeDesignInputShape } from "../domain/implementation-request";
import type { AppToolRegistry } from "../usecase/app-tool-registry";
import { completeDesign, type ImplementationDependencies } from "../usecase/start-implementation";

export function registerImplementationTool(
  registry: Pick<AppToolRegistry, "register">,
  deps: ImplementationDependencies,
): void {
  registry.register(
    {
      name: "complete_design",
      description:
        '承認した設計の完了を mantra に知らせます。主の AI が呼び、サブエージェントからは呼ばないでください。会話 ID、プロジェクト、作業ディレクトリ、エージェント、実行コマンドは引数で指定しません。設計だけの完了は mode=design_only で知らせ、実装に進むときは mode=implement と skill・skill_source・subject・base_commit を渡して、新しい会話と worktree で実装を始めます。全体の設定の実装スキルを使うときは、skill_source に {setting: "implementation_skill"} を指定します。',
      input: completeDesignInputShape,
      alwaysLoad: true,
      autoAllow: true,
      handler: async (value, context) => {
        const outcome = await completeDesign(deps, context, value);
        return outcome.ok
          ? { isError: false, text: JSON.stringify(outcome.value) }
          : { isError: true, text: outcome.message };
      },
    },
    ["chat"],
  );
}

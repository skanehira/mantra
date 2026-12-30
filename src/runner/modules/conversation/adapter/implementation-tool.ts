import { completeDesignInputShape } from "../domain/implementation-request";
import type { AppToolRegistry } from "../../../../shared/agent-tools";
import { completeDesign, type ImplementationDependencies } from "../usecase/start-implementation";

export function registerImplementationTool(
  registry: Pick<AppToolRegistry, "register">,
  deps: ImplementationDependencies,
): void {
  registry.register(
    {
      name: "complete_design",
      description:
        "承認した設計の完了を mantra に知らせます。主の AI が呼び、サブエージェントからは呼ばないでください。会話 ID、プロジェクト、作業ディレクトリ、エージェント、実行コマンドは引数で指定しません。設計だけの完了は mode=design_only で知らせ、実装に進むときは mode=implement と skill・subject・base_commit を渡して、同じ会話に実装の指示を預け、会話の工程を実装にします。実装は、完了を知らせた番が終わってから預けた指示で始まります。この番では実装を始めず、結果を報告して番を終えてください。実装の番では完了を知らせないでください。設計は dev-spec か dev-feat-spec、実装は dev-impl か dev-feat-impl を使います。skill には dev-feat-impl か dev-impl を指定します。実装スキルは設計スキルの起動記録で決まり (dev-feat-spec なら dev-feat-impl、dev-spec なら dev-impl)、記録がある会話では skill が記録に合う必要があります。記録が無い会話では skill に渡した実装スキルを使います。skill_source は指定しません。",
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

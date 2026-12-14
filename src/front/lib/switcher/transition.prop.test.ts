import { fc } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import { stepSwitcher, type SwitcherEvent, type SwitcherPhase } from "./transition";

const phases: SwitcherPhase[] = ["closed", "loading", "shown", "failed"];
const events: { name: string; event: (current: number | null) => SwitcherEvent }[] = [
  { name: "開く (前に読んだ候補なし)", event: () => ({ kind: "open", cached: false }) },
  { name: "開く (前に読んだ候補あり)", event: () => ({ kind: "open", cached: true }) },
  { name: "開き直す", event: () => ({ kind: "reopen" }) },
  { name: "閉じる", event: () => ({ kind: "close" }) },
  { name: "ほかの画面へ移る", event: () => ({ kind: "navigate" }) },
  { name: "履歴で戻る", event: () => ({ kind: "history" }) },
  { name: "要求を送る", event: (current) => ({ kind: "request", id: (current ?? 0) + 1 }) },
  {
    name: "前の要求の応答が届く",
    event: (current) => ({ kind: "response", id: (current ?? 0) - 1 }),
  },
  { name: "応答が届く", event: (current) => ({ kind: "response", id: current ?? -1 }) },
  { name: "失敗が届く", event: (current) => ({ kind: "failure", id: current ?? -1 }) },
  { name: "外から更新が届く", event: () => ({ kind: "update" }) },
  { name: "時間が過ぎる", event: () => ({ kind: "time" }) },
  { name: "大きさが変わる", event: () => ({ kind: "resize" }) },
  { name: "画面が隠れる", event: () => ({ kind: "hide" }) },
  { name: "削除される", event: () => ({ kind: "delete" }) },
];
const table: Record<SwitcherPhase, string[]> = {
  closed: [
    "loading:reset,load",
    "shown:reset,load",
    "closed:",
    "closed:",
    "closed:",
    "closed:",
    "closed:",
    "closed:",
    "closed:",
    "closed:",
    "closed:",
    "closed:",
    "closed:",
    "closed:",
    "closed:",
  ],
  loading: [
    "loading:",
    "loading:",
    "loading:",
    "closed:abort",
    "closed:abort",
    "closed:abort",
    "loading:abort",
    "loading:",
    "shown:accept",
    "failed:showFailure",
    "loading:load",
    "loading:",
    "loading:reveal",
    "loading:",
    "loading:",
  ],
  shown: [
    "shown:",
    "shown:",
    "shown:",
    "closed:abort",
    "closed:abort",
    "closed:abort",
    "shown:abort",
    "shown:",
    "shown:accept",
    "shown:showUpdateFailure",
    "shown:load",
    "shown:",
    "shown:reveal",
    "shown:",
    "shown:",
  ],
  failed: [
    "failed:",
    "failed:",
    "failed:",
    "closed:abort",
    "closed:abort",
    "closed:abort",
    "loading:abort",
    "failed:",
    "failed:",
    "failed:",
    "loading:load",
    "failed:",
    "failed:reveal",
    "failed:",
    "failed:",
  ],
};
type Model = { phase: SwitcherPhase; request: number | null };

it("切り替えの窓の状態と出来事の全組で、表のとおりに移り、今の要求の応答と失敗だけを使う", () => {
  const visited = new Set<string>();
  const command = (index: number): fc.Command<Model, { state: Model }> => ({
    check: () => true,
    run(model, real) {
      const { name, event } = events[index]!;
      const answer = name === "応答が届く" || name === "失敗が届く";
      const expected =
        answer && model.request === null ? `${model.phase}:` : table[model.phase][index]!;
      const result = stepSwitcher(real.state, event(model.request));
      expect(`${result.state.phase}:${result.effects.join(",")}`).toBe(expected);
      visited.add(`${model.phase}:${index}`);
      const [phase] = expected.split(":") as [SwitcherPhase];
      model.request =
        phase === "closed" ||
        result.effects.includes("accept") ||
        result.effects.some((effect) => effect.endsWith("Failure"))
          ? null
          : name === "要求を送る"
            ? (model.request ?? 0) + 1
            : phase !== model.phase && name === "外から更新が届く"
              ? null
              : model.request;
      model.phase = phase;
      real.state = result.state;
    },
    toString: () => events[index]!.name,
  });
  const start = (phase: SwitcherPhase) => {
    const request = phase === "loading" || phase === "shown" ? 1 : null;
    return { model: { phase, request }, real: { state: { phase, request } } };
  };
  for (const phase of phases)
    for (const index of events.keys()) fc.modelRun(() => start(phase), [command(index)]);
  expect(visited.size).toBe(phases.length * events.length);
  fc.assert(
    fc.property(
      fc.commands(events.map((_event, index) => fc.constant(command(index)))),
      (commands) => {
        fc.modelRun(() => start("closed"), commands);
      },
    ),
  );
});

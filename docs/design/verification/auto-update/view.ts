type ViewState = { parent: string; runner: string; activeKind: string };

const app = (v: ViewState) => {
  const { parent, runner } = v;
  if (parent === "stopped") return "停止";
  if (parent === "stoppingRestore" || parent === "startingRestore") return "復元中";
  if (parent === "stoppingUpdate" || parent === "startingUpdate") return "切り替え中";
  if (runner === "built" || runner === "requested") return "切り替え待ち";
  if (runner === "preparing") return "更新を準備中";
  if (runner === "checking" || runner === "planned") return "最新の main を確認中";
  return "待機中";
};
export const state = (v: ViewState) => ({
  アプリ: app(v),
  AI: v.activeKind === "none" ? "止まっている" : "作業中",
});
export const step = (action: unknown) => {
  const name = String(action).split("!").pop();
  switch (name) {
    case "MainAdvance": return "main が進んだ";
    case "Tick": return "確認の時間が来た";
    case "PlanNoDiff": return "差が無い";
    case "PlanDiff": return "差がある";
    case "SkipPlan": return "確認できなかった";
    case "SkipBusy": return "AI か受理済みの作業が動いているのでやめた";
    case "LockAndPrepare": return "止まっているのを確かめて準備を始めた";
    case "PrepareFail": return "取り込みやビルドに失敗した";
    case "PrepareSuccess": return "ビルドができた";
    case "RequestSwitch": return "切り替えを頼んだ";
    case "ParentBeginUpdate": return "親が止め始めた";
    case "StopChildrenUpdate": return "2 つが止まった";
    case "ParentSwap": return "新しい版に入れ替えた";
    case "ParentStartUpdate": return "新しい版で起動し直した";
    case "DenyUpdate": return "親が断った";
    case "BeginRestore": return "復元が始まった";
    case "StopChildrenRestore": return "2 つが止まった";
    case "ParentRestoreDone": return "復元が終わった";
    case "ParentStartRestore": return "元の版で起動し直した";
    case "Signal": return "停止の合図が届いた";
    case "Done": return null;
    case "StartWork": return "AI の作業が始まった";
    case "AcceptWork": return "依頼を受け付けた";
    case "BeginAcceptedWork": return "受け付けた作業が始まった";
    case "EndWork": return "AI の作業が終わった";
    default: return name;
  }
};
export const title = "アプリの自動更新";

export const taskCategories = [
  { key: "read", name: "調べる", examples: "コード・設計書・記録を読む、調査する、原因を探す" },
  { key: "design", name: "設計", examples: "設計書・issue の本文・計画を書く、設計を相談する" },
  { key: "implement", name: "実装", examples: "コードやテストを書く・直す" },
  {
    key: "test",
    name: "テスト",
    examples: "テスト・lint・型検査・ビルドを流し、結果を確かめる",
  },
  {
    key: "review",
    name: "レビュー",
    examples: "差分や文書を別のコンテキストで検査し、指摘を直す",
  },
  {
    key: "consult",
    name: "開発者とのやりとり",
    examples: "開発者に質問する、確認を取る、承認を待つ",
  },
  { key: "other", name: "その他", examples: "上のどれにも当たらない" },
  {
    key: "excluded",
    name: "対象外",
    examples:
      "コミットを作る、PR を作る、CI を待つ・直す、merge して後片付けし、完了を報告する、前提を確かめる、worktree を作る、依存を入れる",
  },
] as const;

export type TaskCategory = (typeof taskCategories)[number]["key"];
export const taskCategoryKeys = taskCategories.map(({ key }) => key) as [
  TaskCategory,
  ...TaskCategory[],
];
const keys = new Set<string>(taskCategoryKeys);
export const isTaskCategory = (value: unknown): value is TaskCategory =>
  typeof value === "string" && keys.has(value);
export const pendingCategory = "pending";
export const pendingCategoryName = "分類待ち";
export const categoryName = (key: string): string =>
  taskCategories.find((category) => category.key === key)?.name ?? pendingCategoryName;
export const categoryTable = taskCategories
  .map(({ key, name, examples }) => `- ${key} (${name}): ${examples}`)
  .join("\n");

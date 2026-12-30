import { describe, expect, it } from "vite-plus/test";
import { collectNodeOnlySharedModules, nodeOnlySharedModules } from "./shared-node-boundary";

describe("Node 専用の共有モジュールの一覧", () => {
  it("一覧は src/shared の実際の Node 専用のモジュールをすべて覆う", () => {
    expect([...nodeOnlySharedModules].sort()).toEqual(collectNodeOnlySharedModules());
  });
});

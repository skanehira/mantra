import { expect, it } from "vite-plus/test";
import { ollamaModelInfo, parseOllamaCatalog } from "./ollama-cloud";

it("ツールに対応するモデルだけを重複なく残し、既定の 1214 版を先頭に置いて既定にする", () => {
  const parsed = parseOllamaCatalog({
    models: [
      { model: "llama3", capabilities: ["completion"] },
      { model: "qwen3:cloud", capabilities: ["tools"] },
      { model: "deepseek-v4.1-flash:1214", capabilities: ["tools", "vision"] },
      { model: "qwen3:cloud", capabilities: ["tools"] },
      { model: "bad id", capabilities: ["tools"] },
      { model: "", capabilities: ["tools"] },
    ],
  })._unsafeUnwrap();
  expect(ollamaModelInfo(parsed)).toEqual([
    {
      id: "deepseek-v4.1-flash:1214",
      displayName: "deepseek-v4.1-flash:1214 (既定)",
      isDefault: true,
      apiProvider: "ollama-cloud",
    },
    {
      id: "qwen3:cloud",
      displayName: "qwen3:cloud",
      isDefault: false,
      apiProvider: "ollama-cloud",
    },
  ]);
});

it("既定の 1214 版が一覧に無ければ、別のモデルを既定にしない", () => {
  const parsed = parseOllamaCatalog({
    models: [{ model: "qwen3:cloud", capabilities: ["tools"] }],
  })._unsafeUnwrap();
  expect(ollamaModelInfo(parsed)).toEqual([
    {
      id: "qwen3:cloud",
      displayName: "qwen3:cloud",
      isDefault: false,
      apiProvider: "ollama-cloud",
    },
  ]);
});

it("壊れた応答はエラーにする", () => {
  expect(parseOllamaCatalog({ models: "broken" }).isErr()).toBe(true);
  expect(parseOllamaCatalog(null).isErr()).toBe(true);
});

it("空の一覧は正常な空の配列になる", () => {
  expect(parseOllamaCatalog({ models: [] })._unsafeUnwrap()).toEqual([]);
});

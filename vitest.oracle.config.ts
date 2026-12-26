import { defineConfig } from "vite-plus";

// The oracle file is named `*.oracle.ts` so the repository's own Vitest config
// (`*.test.ts` includes) does not pick it up, and the gap check gets a config
// without `test.projects`, which it refuses.
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/front/buffer/*.oracle.ts"],
  },
});

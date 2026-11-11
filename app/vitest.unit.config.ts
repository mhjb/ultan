import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: {
    jsx: "automatic",
    jsxImportSource: "hono/jsx",
  },
  test: {
    environment: "node",
    include: ["tests/unit/**/*.ts", "tests/integration/**/*.ts"],
    fileParallelism: false,
  },
});

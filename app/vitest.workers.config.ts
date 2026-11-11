import { defineWorkersConfig } from "@cloudflare/vitest-pool-workers/config";

export default defineWorkersConfig({
  test: {
    include: ["tests/workers/**/*.ts"],
    poolOptions: {
      workers: {
        wrangler: { configPath: "./wrangler.example.jsonc" },
      },
    },
  },
});

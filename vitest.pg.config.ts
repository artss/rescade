import { defineConfig } from "vitest/config";

/** Postgres sources against real servers; run through scripts/pg-test.sh (`pnpm test:pg`), which starts them. */
export default defineConfig({
  test: { include: ["packages/*/test/**/*.pg.ts"], testTimeout: 120_000, hookTimeout: 120_000 },
});

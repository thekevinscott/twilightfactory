import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

// SUITE=budget runs only the timing budgets in tests/budget, which need a runner to themselves (#268).
const budget = process.env.SUITE === "budget";

export default defineConfig({
  test: {
    include: budget
      ? ["tests/budget/**/*.test.ts"]
      : [
        "tests/**/*.test.ts",
        "packages/test-proxy/tests/**/*.test.ts",
        "packages/gh/tests/**/*.test.ts",
        "packages/state-machine/tests/**/*.test.ts",
      ],
    exclude: budget ? configDefaults.exclude : [...configDefaults.exclude, "tests/budget/**"],
    setupFiles: [fileURLToPath(new URL("./setup.ts", import.meta.url))],
    // Longer than waitForStatus's 15s.
    testTimeout: 20_000,
    // One file at a time, so no launch competes with another for the CPU.
    ...(budget ? { fileParallelism: false } : {}),
  },
});

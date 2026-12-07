import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

// SUITE=budget runs only the timing budgets in tests/budget, which need a runner to themselves (#268).
const budget = process.env.SUITE === "budget";

// Each dirsql watch holds a libuv pool thread for the life of the process (#1209, #1236). tf opens one checkout,
// but a spec file opens many in one worker, and the default four threads starve every file read.
// <FLAG:3> test-only headroom; forked workers inherit it. The real fix is a watch that holds no pool thread.
process.env.UV_THREADPOOL_SIZE ??= "64";

export default defineConfig({
  test: {
    include: budget
      ? ["tests/budget/**/*.test.ts"]
      : [
        "tests/**/*.test.ts",
        "packages/test-proxy/tests/**/*.test.ts",
        "packages/gh/tests/**/*.test.ts",
        "packages/state-machines/*/tests/**/*.test.ts",
      ],
    exclude: budget ? configDefaults.exclude : [...configDefaults.exclude, "tests/budget/**"],
    setupFiles: [fileURLToPath(new URL("./setup.ts", import.meta.url))],
    // Each tf spec starts a multi-threaded tf; on 4 vCPUs, 2 workers cut the tf-spec median ~26% vs 3 for ~12% more wall (#274).
    maxWorkers: "50%",
    // Longer than waitForStatus's 15s.
    testTimeout: 20_000,
    // One file at a time, so no launch competes with another for the CPU.
    ...(budget ? { fileParallelism: false } : {}),
  },
});

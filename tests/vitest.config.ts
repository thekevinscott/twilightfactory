import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

const setupFiles = [fileURLToPath(new URL("./setup.ts", import.meta.url))];

// Budgets time tf, so they run first and alone: other files starting tf beside them slow every launch.
export default defineConfig({
  test: {
    // Longer than waitForStatus's 15s.
    testTimeout: 20_000,
    projects: [
      {
        extends: true,
        test: {
          name: "budget",
          include: ["tests/specs/budget/**/*.test.ts"],
          setupFiles,
          fileParallelism: false,
          // Not 0: vitest runs a single-worker project with groupOrder 0 last.
          sequence: { groupOrder: 1 },
        },
      },
      {
        extends: true,
        test: {
          name: "specs",
          include: [
            "tests/**/*.test.ts",
            "packages/test-proxy/tests/**/*.test.ts",
            "packages/gh/tests/**/*.test.ts",
            "packages/state-machine/tests/**/*.test.ts",
          ],
          exclude: [...configDefaults.exclude, "tests/specs/budget/**"],
          setupFiles,
          sequence: { groupOrder: 2 },
        },
      },
    ],
  },
});

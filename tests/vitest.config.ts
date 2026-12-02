import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "tests/**/*.test.ts",
      "packages/test-proxy/tests/**/*.test.ts",
      "packages/gh/tests/**/*.test.ts",
      "packages/state-machine/tests/**/*.test.ts",
    ],
    setupFiles: [fileURLToPath(new URL("./setup.ts", import.meta.url))],
    // Each tf spec starts a multi-threaded tf; on 4 vCPUs, 2 workers cut the tf-spec median ~26% vs 3 for ~12% more wall (#274).
    maxWorkers: "50%",
    // Longer than waitForStatus's 15s.
    testTimeout: 20_000,
  },
});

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
    // Longer than waitForStatus's 15s.
    testTimeout: 20_000,
  },
});

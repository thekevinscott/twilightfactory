import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig, type ViteUserConfig } from 'vitest/config';

// SUITE=budget runs only the timing budgets in tests/budget, which need a runner to themselves (#268).
// SUITE=prose runs only spec-prose, which reads the docs package's parser, in a CI step of its own (#2476).
// Otherwise integration specs only: packages' unit tests are for agents' own use and never run in CI (#2361).
const suites: Record<string, string[]> = {
  budget: ['tests/budget/**/*.test.ts'],
  prose: ['packages/docs/tests/spec-prose.test.ts'],
};
const suite = suites[process.env.SUITE ?? ''];
const budget = process.env.SUITE === 'budget';

// Each dirsql watch holds a libuv pool thread for the life of the process (#1209, #1236). tf opens one checkout,
// but a spec file opens many in one worker, and the default four threads starve every file read.
process.env.UV_THREADPOOL_SIZE ??= '64';

export default defineConfig({
  // mod/tsconfig.json extends a folder Claude Code writes only once it loads the mod, so a spec that imports a mod hook
  // failed to transform on a fresh checkout. No tsconfig here sets an option the transform reads. Vite omits the key from
  // its type but passes it through.
  oxc: { tsconfig: false } as ViteUserConfig['oxc'],
  test: {
    include: suite ?? ['tests/**/*.test.ts'],
    exclude: suite ? configDefaults.exclude : [...configDefaults.exclude, 'tests/budget/**'],
    setupFiles: [fileURLToPath(new URL('./setup.ts', import.meta.url))],
    globalSetup: [fileURLToPath(new URL('./warm-review-cache.ts', import.meta.url))],
    // Each tf spec starts a multi-threaded tf; on 4 vCPUs, 2 workers cut the tf-spec median ~26% vs 3 for ~12% more wall (#274).
    maxWorkers: '50%',
    // Longer than waitForStatus's 15s.
    testTimeout: 20_000,
    // Set only on a train's run, as a stopgap for flakes (#3532).
    retry: Number(process.env.RETRY || 0),
    // One file at a time, so no launch competes with another for the CPU.
    ...(budget ? { fileParallelism: false } : {}),
  },
});

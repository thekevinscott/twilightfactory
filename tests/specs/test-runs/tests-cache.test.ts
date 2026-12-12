/**
 * tf's compile cache and jiti's transform cache survive across containers and CI runs. A container's first tf launch otherwise spends about 2.3s compiling (#268, #274).
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

const cache = '$' + '{TEST_CACHE}';
const read = (file: string) => readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8');

// A container's first tf launches compile Pi and transform its extensions from scratch (about 2.3s, #268).
// Keeping tf's compile cache and jiti's transform cache on the host, and across CI runs, skips that (#274).
/** The caches live on the host, so each new test container reuses them. jiti has no setting for its cache path, so its tmp dir is mounted. */
test.skip('The test container keeps the compile and transform caches in a host directory', () => {
  const { tests } = parse(read('tests/docker/compose.yaml')).services;
  expect(tests.environment.XDG_CACHE_HOME).toBe('/tmp/cache');
  expect(tests.volumes).toContain(`${cache}/xdg:/tmp/cache`);
  // jiti caches under os.tmpdir(), with no setting to move it.
  expect(tests.volumes).toContain(`${cache}/jiti:/tmp/jiti`);
  expect(read('tests/docker/run.sh')).toMatch(/mkdir -p "\$TEST_CACHE\/xdg" "\$TEST_CACHE\/jiti"/);
});

/** Every run starts from main's caches, and only main writes them, so branches don't overwrite each other's. */
test.skip('CI restores the caches before the tests and main saves them after', () => {
  const restore = parse(read('.github/actions/setup-tests/action.yml')).runs.steps.find((step: { uses?: string }) =>
    step.uses?.startsWith('actions/cache/restore@'),
  );
  expect(restore.with.path).toBe('.cache/tests');
  const { steps } = parse(read('.github/workflows/tests.yml')).jobs.tests;
  const run = steps.findIndex((step: { run?: string }) => step.run?.includes('tests/docker/run.sh'));
  const save = steps.findIndex((step: { uses?: string }) => step.uses?.startsWith('actions/cache/save@'));
  expect(save).toBeGreaterThan(run);
  expect(steps[save].with.path).toBe('.cache/tests');
  expect(steps[save].if).toContain("github.ref == 'refs/heads/main'");
});

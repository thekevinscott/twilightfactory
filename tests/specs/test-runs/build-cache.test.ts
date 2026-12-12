/**
 * CI keeps each package's build and wireit fingerprint across runs, so a run rebuilds only the packages whose sources changed. A cold tsc build took 10.6s of each job's start (#274).
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

const read = (file: string) => readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8');

// Each CI job's `just test` starts with a cold tsc build of the four packages: 10.6s of the 12.7s before
// vitest starts, against about 0.5s for compose itself (#274). Keeping each package's dist and wireit's
// fingerprint across runs lets wireit skip every package whose sources did not change.
const paths = ['packages/*/dist', 'packages/*/.wireit', 'packages/state-machines/*/dist', 'packages/state-machines/*/.wireit'];

/** Every shard starts from main's last build, so wireit skips the packages that did not change. */
test.skip('CI restores the packages built by the last run on main before the tests', () => {
  const { steps } = parse(read('.github/actions/setup-tests/action.yml')).runs;
  const restore = steps.find(
    (step: { uses?: string; with?: { key?: string } }) => step.uses?.startsWith('actions/cache/restore@') && step.with?.key?.startsWith('build-'),
  );
  expect(restore.with.path.trim().split('\n')).toEqual(paths);
  expect(restore.with['restore-keys']).toBe('build-');
});

/** Only main writes the cache, after its tests, so a branch never overwrites the build other runs start from. */
test.skip('Main saves the built packages after the tests', () => {
  const { steps } = parse(read('.github/workflows/tests.yml')).jobs.tests;
  const run = steps.findIndex((step: { run?: string }) => step.run?.includes('tests/docker/run.sh'));
  const save = steps.findIndex(
    (step: { uses?: string; with?: { key?: string } }) => step.uses?.startsWith('actions/cache/save@') && step.with?.key?.startsWith('build-'),
  );
  expect(save).toBeGreaterThan(run);
  expect(steps[save].with.path.trim().split('\n')).toEqual(paths);
  expect(steps[save].if).toContain("github.ref == 'refs/heads/main'");
});

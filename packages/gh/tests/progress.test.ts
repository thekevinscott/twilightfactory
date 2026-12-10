/** Specs for testsProgress, which reads a running tests run's progress from its check runs (#1024). */
import { expect, test } from 'vitest';
import * as gh from '../src/index.js';

const github = (check_runs: { name: string; output: { title: string; summary: string } }[]) =>
  ({ rest: { checks: { listForRef: async () => ({ data: { check_runs } }) } } }) as never;

/** tests.yml runs the suite in one job since #2357, which posts a single `tests progress` check with no shard in its name. */
test('It reads the one tests progress check of an unsharded run', async () => {
  const progress = await gh.testsProgress(github([{ name: 'tests progress', output: { title: '12/40', summary: 'It shows help' } }]), 'owner/name', 'abc');
  expect(progress).toEqual({ done: 12, total: 40, failed: ['It shows help'] });
});

/** A sharded workflow, such as a downstream repo's, still reports one check per shard, and tf adds them up. */
test('It still sums the checks of a sharded run', async () => {
  const progress = await gh.testsProgress(
    github([
      { name: 'tests progress (1/2)', output: { title: '3/10', summary: '' } },
      { name: 'tests progress (2/2)', output: { title: '4/10', summary: 'a\nb' } },
      { name: 'tests', output: { title: '9/9', summary: '' } },
    ]),
    'owner/name',
    'abc',
  );
  expect(progress).toEqual({ done: 7, total: 20, failed: ['a', 'b'] });
});

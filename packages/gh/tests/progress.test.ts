/** Specs for progressOf, which reads a running tests run's progress from its check runs (#1024, #3395). */
import { expect, test } from 'vitest';
import * as gh from '../src/index.js';

/** tests.yml runs the suite in one job since #2357, which posts a single `tests progress` check with no shard in its name. */
test.skip('It reads the one tests progress check of an unsharded run', () => {
  const progress = gh.progressOf([{ name: 'tests progress', output: { title: '12/40', summary: 'It shows help' } }]);
  expect(progress).toEqual({ done: 12, total: 40, failed: ['It shows help'] });
});

/** A sharded workflow, such as a downstream repo's, still reports one check per shard, and tf adds them up. */
test.skip('It still sums the checks of a sharded run', () => {
  const progress = gh.progressOf([
    { name: 'tests progress (1/2)', output: { title: '3/10', summary: '' } },
    { name: 'tests progress (2/2)', output: { title: '4/10', summary: 'a\nb' } },
    { name: 'tests', output: { title: '9/9', summary: '' } },
  ]);
  expect(progress).toEqual({ done: 7, total: 20, failed: ['a', 'b'] });
});

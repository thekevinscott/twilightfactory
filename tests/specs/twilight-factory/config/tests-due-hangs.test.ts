import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { testsDue } from '../../../../packages/twilight-factory/src/tests-due.ts';

// #1601: a tests_due command that never exits is killed by the timeout and counts as not due.
test('A tests_due command that hangs is killed after the timeout and counts as not due', async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), "tests_due = 'sleep 600'\n");
  process.env.TF_TESTS_DUE_TIMEOUT_MS = '500';
  try {
    const result = await Promise.race([
      testsDue(cwd, { inProgress: false, lastRun: null, newCommits: 1 }),
      sleep(5000).then(() => 'still running after 5s'),
    ]);
    expect(result).toMatchObject({ due: false, failure: { exitCode: null } });
  } finally {
    delete process.env.TF_TESTS_DUE_TIMEOUT_MS;
  }
});

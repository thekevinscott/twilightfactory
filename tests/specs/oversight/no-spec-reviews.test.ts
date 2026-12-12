/** The retired `tf spec-reviews` command (#747). */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

/** Test changes are checked in the review step, so tf has no spec reviewer and the command is gone from the CLI and its help (#747). */
test.skip('tf has no spec-reviews command', async () => {
  const run = promisify(execFile)(cli[0], [...cli.slice(1), 'spec-reviews'], { cwd: gitRepo(), encoding: 'utf8' });
  await expect(run).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('too many arguments') });
  expect(await promisify(execFile)(cli[0], [...cli.slice(1), '--help'], { encoding: 'utf8' }).then(({ stdout }) => stdout)).not.toContain('spec-reviews');
});

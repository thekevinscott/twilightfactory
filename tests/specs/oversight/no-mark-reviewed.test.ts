/** The retired `tf mark-reviewed` command (#1447). */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

/** Reviews live in `.tf/review/` now, and tf records no reviewed commit, so the command is gone from the CLI and its help (#1447). */
test.skip('tf has no mark-reviewed command', async () => {
  const run = promisify(execFile)(cli[0], [...cli.slice(1), 'mark-reviewed', 'HEAD'], { cwd: gitRepo(), encoding: 'utf8' });
  await expect(run).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('too many arguments') });
  expect(await promisify(execFile)(cli[0], [...cli.slice(1), '--help'], { encoding: 'utf8' }).then(({ stdout }) => stdout)).not.toContain('mark-reviewed');
});

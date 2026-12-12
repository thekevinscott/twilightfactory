/**
 * With no loop running, `tf state` and `tf status` send nothing to GitHub. Only the loop's client talks to GitHub (#1159).
 */
import { execFile } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

// No loop runs here: its runtime folder is empty. Only the loop's gh talks to GitHub (#1159).
const withoutLoop = async (...args: string[]) => {
  const { log } = await proxyRequests();
  const env = { ...process.env, ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_no_loop', XDG_RUNTIME_DIR: mkdtempSync(path.join(tmpdir(), 'tf-runtime-')) };
  await promisify(execFile)(cli[0], [...cli.slice(1), ...args], { cwd: gitRepo(), env, encoding: 'utf8' }).catch(() => undefined);
  return requestLog(log);
};

/** A command with no loop to ask must not fall back to reading GitHub, or each screen would spend calls of its own (#1159). */
test.skip('tf state reads nothing from GitHub when no loop answers', async () => {
  expect(await withoutLoop('state', '--json')).toEqual([]);
});

/** Same rule as `tf state`, for the status text. */
test.skip('tf status reads nothing from GitHub when no loop answers', async () => {
  expect(await withoutLoop('status')).toEqual([]);
});

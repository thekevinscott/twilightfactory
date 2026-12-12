/**
 * Agents run their specs on GitHub Actions with `tf test`, not on this box, which has run out of memory before (#1704). Read
 * through `tf prompt` (#2370).
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

/** The issue agent's task names `tf test` for any spec past its one local red run. */
test.skip("An issue agent's task recommends tf test for specs beyond the red step", async () => {
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('prompts/issue-and-pr'), GH_TOKEN: 'gho_prompts' });
  const { stdout: prompt } = await promisify(execFile)(cli[0], [...cli.slice(1), 'prompt', 'issue', '12'], { cwd, env, encoding: 'utf8' });
  expect(prompt).toContain('`tf test`');
}, 60_000);

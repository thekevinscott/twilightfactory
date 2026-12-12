/**
 * The red commit: the failing spec lands alone in the first commit, and its quoted failure under `Red:` opens the PR body (#919). Read through
 * `tf prompt` (#2370).
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));

/** The prompt also tells the agent not to rerun the spec after the fix, since the train's run is the green check. */
test.skip("The issue agent's task asks for the failing spec alone in the first commit, with its failure under Red:", async () => {
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('prompts/issue-and-pr'), GH_TOKEN: 'gho_prompts' });
  const { stdout: prompt } = await promisify(execFile)(cli[0], [...cli.slice(1), 'prompt', 'issue', '12'], { cwd, env, encoding: 'utf8' });
  expect(prompt).toContain('first commit holds only the new or changed spec');
  expect(prompt).toContain('`Red:`');
  expect(prompt).toMatch(/don't run the spec again/i);
}, 60_000);

/** The worker's brief and AGENTS.md give the same rule, so an agent reads it however it was started. */
test.skip.each(['packages/twilight-factory/mod/worker/tf-worker.md', 'AGENTS.md'])('%s asks for the red commit and the Red: section', file => {
  const text = readFileSync(`${root}${file}`, 'utf8');
  expect(text).toContain('only the new or changed spec');
  expect(text).toContain('`Red:`');
});

/**
 * The PR agent's prompt tells it to merge the base in every time (#844), and carries the PR's branches and Kevin's
 * comments. Read as the mod does, with `tf prompt pr 40` against a running loop (#2370). The fixture's pull request 40
 * is `fix-thing` into main, with one comment of Kevin's.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const pullRequestPrompt = async (token: string) => {
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('prompts/pr-thread'), GH_TOKEN: token });
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'prompt', 'pr', '40'], { cwd, env, encoding: 'utf8' });
  return stdout;
};

/**
 * GitHub can call a PR conflicting while git merges it cleanly. Merging the base in anyway gives GitHub a new head to
 * recompute (#844).
 */
test.skip('The PR agent merges the base in even when git finds no conflict', async () => {
  const prompt = await pullRequestPrompt('gho_pr_prompt_merge');
  expect(prompt).not.toContain('If the branch conflicts');
  expect(prompt).toMatch(/Always merge it.*even when.*merges cleanly/s);
}, 60_000);

/** The agent gets the merge command, the PR's branch, Kevin's comments and where to write its reply (#782). */
test.skip("The agent's prompt names the PR's branches and carries its comments", async () => {
  const prompt = await pullRequestPrompt('gho_pr_prompt_thread');
  expect(prompt).toContain('git merge origin/main');
  expect(prompt).toContain('`fix-thing`');
  expect(prompt).toContain('Please rename it');
  expect(prompt).toContain('.state/pr/comment.md');
}, 60_000);

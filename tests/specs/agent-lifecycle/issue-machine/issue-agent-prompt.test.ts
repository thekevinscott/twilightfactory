/**
 * The tf-worker agent has no GitHub access, so the issue agent's task carries the issue and its comments (#805). Each
 * spec reads the task as the mod does, with `tf prompt issue 12` against a running loop (#2370). The fixture's issue 12
 * has one comment, and pull request 40 for it was closed unmerged with a comment of Kevin's.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const issuePrompt = async (token: string) => {
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('prompts/issue-thread'), GH_TOKEN: token });
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'prompt', 'issue', '12'], { cwd, env, encoding: 'utf8' });
  return stdout;
};

/**
 * Everything the agent knows about the issue comes from this task. It names the blocked-by file and never comment.md,
 * since an issue's agent never comments (#1463).
 */
test.skip("The issue agent's task carries the issue's title, body and comments, and names no comment.md", async () => {
  const prompt = await issuePrompt('gho_issue_prompt_thread');
  expect(prompt).toContain('Work on issue #12: Fix the thing');
  expect(prompt).toContain('The thing is broken.');
  expect(prompt).toContain('Use the second approach');
  expect(prompt).not.toContain('comment.md');
  expect(prompt).toContain('.state/agent/blocked-by.md');
  expect(prompt).toContain('`issue-12`');
}, 60_000);

/** No pull request waits on Kevin, so the task never asks for an approval line or a draft (#1207). */
test.skip("The issue agent's task never asks it to wait on Kevin's approval", async () => {
  const prompt = await issuePrompt('gho_issue_prompt_approval');
  expect(prompt).not.toContain("Needs Kevin's approval");
  expect(prompt).not.toMatch(/draft/i);
}, 60_000);

/** The first commit's body opens the PR body, so the task asks for a summary there (#251). */
test.skip("The issue agent's task asks for a commit body that says what changed and why", async () => {
  expect(await issuePrompt('gho_issue_prompt_body')).toContain('commit message a body of one or two plain sentences on what changed and why');
}, 60_000);

/** A fresh attempt after Kevin closed a PR unmerged starts from what he said on it (#1115). */
test.skip("The issue agent's task carries the issue's PRs closed unmerged and their comments", async () => {
  const prompt = await issuePrompt('gho_issue_prompt_rejected');
  expect(prompt).toContain('https://github.com/thekevinscott/twilightfactory/pull/40');
  expect(prompt).toContain('Wrong approach, keep the old flag');
}, 60_000);

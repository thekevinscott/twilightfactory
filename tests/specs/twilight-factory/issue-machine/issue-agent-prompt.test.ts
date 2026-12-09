/** The tf-worker agent has no GitHub access, so the issue agent's task carries the issue and its comments (#805). */
import { expect, test } from 'vitest';
import { issueAgentPrompt } from '../../../../packages/twilight-factory/src/issue-machines.ts';
import { fakeGitHub, repo } from '../implementors/fakes.ts';

/**
 * Everything the agent knows about the issue comes from this task. It names the blocked-by file and never comment.md,
 * since an issue's agent never comments (#1463).
 */
test("The issue agent's task carries the issue's title, body and comments, and names no comment.md", async () => {
  const { github } = fakeGitHub(({ url }) =>
    new URL(url).pathname.endsWith('/comments')
      ? [{ body: 'Use the second approach', created_at: '2026-12-02T00:00:00Z' }]
      : { title: 'Fix the thing', body: 'The thing is broken.' },
  );
  const prompt = await issueAgentPrompt(github, repo, 12);
  expect(prompt).toContain('Work on issue #12: Fix the thing');
  expect(prompt).toContain('The thing is broken.');
  expect(prompt).toContain('Use the second approach');
  // #1463: an agent never comments on an issue; it commits a review file or names its blocker.
  expect(prompt).not.toContain('comment.md');
  expect(prompt).toContain('.state/agent/blocked-by.md');
  expect(prompt).toContain('`issue-12`');
});

/** No pull request waits on Kevin, so the task never asks for an approval line or a draft (#1207). */
test("The issue agent's task never asks it to wait on Kevin's approval", async () => {
  const { github } = fakeGitHub(({ url }) => (new URL(url).pathname.endsWith('/comments') ? [] : { title: 't', body: 'b' }));
  const prompt = await issueAgentPrompt(github, repo, 12);
  expect(prompt).not.toContain("Needs Kevin's approval");
  expect(prompt).not.toMatch(/draft/i);
});

/** The first commit's body opens the PR body, so the task asks for a summary there (#251). */
test("The issue agent's task asks for a commit body that says what changed and why", async () => {
  const { github } = fakeGitHub(({ url }) => (new URL(url).pathname.endsWith('/comments') ? [] : { title: 't', body: 'b' }));
  expect(await issueAgentPrompt(github, repo, 12)).toContain('commit message a body of one or two plain sentences on what changed and why');
});

/** A fresh attempt after Kevin closed a PR unmerged starts from what he said on it (#1115). */
test("The issue agent's task carries the issue's PRs closed unmerged and their comments", async () => {
  const { github } = fakeGitHub(({ url }) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/graphql')) {
      const pull = {
        number: 40,
        headRefName: 'issue-12',
        headRefOid: 'abc',
        merged: false,
        closed: true,
        isDraft: false,
        url: 'https://github.com/owner/name/pull/40',
      };
      return { data: { repository: { issue: { closedByPullRequestsReferences: { nodes: [pull] } } } } };
    }
    if (pathname.endsWith('/issues/40/comments')) {
      return [{ body: 'Wrong approach, keep the old flag', created_at: '2026-12-03T00:00:00Z' }];
    }
    if (pathname.endsWith('/comments')) {
      return [];
    }
    return { title: 't', body: 'b' };
  });
  const prompt = await issueAgentPrompt(github, repo, 12);
  expect(prompt).toContain('https://github.com/owner/name/pull/40');
  expect(prompt).toContain('Wrong approach, keep the old flag');
});

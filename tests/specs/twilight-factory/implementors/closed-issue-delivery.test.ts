import path from 'node:path';
import { expect, test } from 'vitest';
import { issueAgent } from '../../../../packages/twilight-factory/src/implementors/issue.ts';
import { checkout, commitChange, fakeGitHub, git, repo } from './fakes.ts';

// #1497: an issue closed after its agent finished is stopped, never delivered.
test("The issue's DELIVER neither pushes nor opens a PR once the issue is closed", async () => {
  const { cwd, origin } = checkout();
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  commitChange(dir, '-m', 'Fix the thing');
  const github = fakeGitHub(({ url }) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/pulls')) { return []; }
    if (pathname.endsWith('/issues/12')) { return { number: 12, state: 'closed', state_reason: 'not_planned' }; }
    if (url.endsWith('/graphql')) { return { data: { repository: { id: 'R_1' }, createPullRequest: { pullRequest: { url: 'https://github.com/owner/name/pull/40' } } } }; }
    return {};
  });
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 't', labels: ['claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  expect(git(origin, 'branch', '--list', 'issue-12')).toBe('');
  expect(github.requests.filter(({ url }) => url.endsWith('/graphql'))).toEqual([]);
});

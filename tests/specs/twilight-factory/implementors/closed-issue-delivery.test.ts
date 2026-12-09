/**
 * An issue closed after its agent finished is stopped, never delivered (#1497). gh's events report the close (#1510).
 */
import path from 'node:path';
import { expect, test } from 'vitest';
import { issueAgent } from '../../../../packages/twilight-factory/src/implementors/issue.ts';
import { checkout, commitChange, fakeGitHub, git, repo } from './fakes.ts';

/** An issue closed as not planned still got a PR from its agent's commits. DELIVER now checks the issue first and does nothing. */
test("The issue's DELIVER neither pushes nor opens a PR once the issue is closed", async () => {
  const { cwd, origin } = checkout();
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  commitChange(dir, '-m', 'Fix the thing');
  const github = fakeGitHub(({ url }) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/pulls')) {
      return [];
    }
    if (url.endsWith('/graphql')) {
      return { data: { repository: { id: 'R_1' }, createPullRequest: { pullRequest: { url: 'https://github.com/owner/name/pull/40' } } } };
    }
    return {};
  });
  const target = issueAgent({
    github: github.github,
    repo,
    cwd,
    issue: { number: 12, title: 't', labels: ['claim'] },
    launch: async () => undefined,
    closed: () => true,
  });
  await target.deliver(dir);
  expect(git(origin, 'branch', '--list', 'issue-12')).toBe('');
  expect(github.requests.filter(({ url }) => url.endsWith('/graphql'))).toEqual([]);
});

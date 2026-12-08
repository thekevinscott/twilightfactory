import path from 'node:path';
import { expect, test } from 'vitest';
import { issueAgent } from '../../../../packages/twilight-factory/src/implementors/issue.ts';
import { pullRequestAgent } from '../../../../packages/twilight-factory/src/implementors/pull-request.ts';
import { commitChange, checkout, fakeGitHub, git, type Request, repo } from './fakes.ts';

// #1436: a branch with no diff from main fixes nothing, so its PR must not close the issue when it merges (#1367).

const openPr = { number: 40, head: { ref: 'issue-12', sha: 'x' }, merged_at: null, state: 'open', draft: false, html_url: '' };

const delivering = (pulls: unknown[]) =>
  fakeGitHub(({ url, body }) => {
    if (url.endsWith('/graphql')) {
      const query = String(body?.query);
      if (query.includes('RepositoryId')) {
        return { data: { repository: { id: 'R_1' } } };
      }
      if (query.includes('PullRequestCreate')) {
        return { data: { createPullRequest: { pullRequest: { url: 'https://github.com/owner/name/pull/40' } } } };
      }
      return { data: {} };
    }
    if (new URL(url).pathname.endsWith('/pulls')) {
      return pulls;
    }
    if (url.endsWith('/pulls/40')) {
      return { node_id: 'PR_40', draft: false };
    }
    return {};
  });

// Every PR body tf wrote, whether it opened the PR or rewrote one.
const bodies = (requests: Request[]) =>
  requests.flatMap(({ method, url, body }) => {
    const created = (body?.variables as { input?: { body?: string } } | undefined)?.input?.body;
    if (created !== undefined) {
      return [created];
    }
    return method === 'PATCH' && url.endsWith('/pulls/40') ? [String(body?.body)] : [];
  });

const closesIssue = (requests: Request[]) =>
  bodies(requests).some(body => /\bFixes #12\b/.test(body)) ||
  requests.some(({ method, url, body }) => method === 'PATCH' && url.endsWith('/issues/12') && body?.state === 'closed');

const branch = () => {
  const { cwd } = checkout();
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  return { cwd, dir };
};

// The agent's work, pushed and in an open PR, then undone by a later commit.
const emptied = (dir: string) => {
  commitChange(dir, '-m', 'Fix the thing', '-m', 'The thing now returns early on empty input.');
  git(dir, 'push', '-q', 'origin', 'issue-12');
  git(dir, 'revert', '--no-edit', 'HEAD');
};

test("The issue's DELIVER opens no PR that closes the issue when the branch has no diff from main", async () => {
  const { cwd, dir } = branch();
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Nothing to change', '-m', 'The thing already works.');
  const github = delivering([]);
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 't', labels: ['claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  expect(closesIssue(github.requests)).toBe(false);
});

test("The issue's DELIVER drops Fixes from its open PR once the agent empties the branch", async () => {
  const { cwd, dir } = branch();
  emptied(dir);
  const github = delivering([openPr]);
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 't', labels: ['claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  expect(closesIssue(github.requests)).toBe(false);
});

test("The PR's DELIVER drops Fixes from an issue's PR once the agent empties the branch", async () => {
  const { cwd, dir } = branch();
  emptied(dir);
  const github = fakeGitHub();
  const target = pullRequestAgent({
    github: github.github,
    repo,
    cwd,
    pr: { number: 40, nodeId: 'PR_40', draft: false, head: 'issue-12' },
    launch: async () => undefined,
  });
  await target.deliver(dir);
  expect(closesIssue(github.requests)).toBe(false);
});

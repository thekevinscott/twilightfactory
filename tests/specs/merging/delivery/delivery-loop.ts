import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';
import { bodyOf, git, github, type Listed, listed, repo, repos, type Sent } from '../train/train-loop.ts';

export { git, repo, runLoop } from '../train/train-loop.ts';

// Specs of delivery drive `tf run` on issue 12, its branch issue-12 and pull request #40, against a bare origin on disk
// and a fixture GitHub (#2370).

export const BRANCH = 'issue-12';
export const poll = { timeout: 30_000, interval: 100 };

export const issueEntry = ({ state = 'open', labels = ['claim'] }: { state?: string; labels?: string[] } = {}) => ({
  number: 12,
  node_id: 'I_12',
  title: 'Issue 12',
  body: '',
  html_url: `https://github.com/${repo}/issues/12`,
  state,
  user: { login: 'kevin' },
  labels: labels.map(name => ({ name })),
  comments: 0,
  created_at: '2026-11-01T00:00:00Z',
  updated_at: '2026-11-01T00:00:00Z',
  closed_at: state === 'closed' ? '2026-11-01T00:00:00Z' : null,
});

export interface BranchPull {
  sha: string;
  state?: 'open' | 'closed';
  merged?: boolean;
}

const branchPull = ({ sha, state = 'open', merged = false }: BranchPull) => ({
  ...listed({ number: 40, ref: BRANCH, sha }),
  state,
  merged_at: merged ? '2026-12-01T00:00:00Z' : null,
  closed_at: state === 'closed' ? '2026-12-01T00:00:00Z' : null,
});

export const delivery = ({ merge = 'main', issue, open = [] }: { merge?: string; issue?: ReturnType<typeof issueEntry>; open?: Listed[] } = {}) => {
  const { origin, checkout } = repos([], merge);
  git(checkout, 'config', 'user.name', 'tf');
  git(checkout, 'config', 'user.email', 'tf@example.com');
  // Absolute, so a hook a spec writes runs from every worktree whatever the global config says.
  git(checkout, 'config', 'core.hooksPath', path.join(checkout, '.git', 'hooks'));
  const fixture = github([]);
  const api = (file: string, body: unknown) => {
    const at = path.join(fixture.dir, 'api.github.com', file);
    mkdirSync(path.dirname(at), { recursive: true });
    writeFileSync(at, JSON.stringify(body));
  };
  // GraphQL is answered at api.github.com/graphql, not under the repo.
  const openPulls = (pulls: Listed[], mergeable = 'MERGEABLE') => {
    fixture.listPulls(pulls);
    // biome-ignore lint/security/noSecrets: a fixture file name, not a secret.
    api('graphql#Conflicts.json', {
      data: {
        repository: {
          pullRequests: { nodes: pulls.map(({ number }) => ({ number, mergeable, mergeStateStatus: mergeable === 'MERGEABLE' ? 'CLEAN' : 'DIRTY' })) },
        },
      },
    });
    // biome-ignore lint/security/noSecrets: a fixture file name, not a secret.
    api('graphql#OpenPullRequestCloses.json', {
      data: { repository: { pullRequests: { nodes: pulls.map(({ number }) => ({ number, closingIssuesReferences: { nodes: [] } })) } } },
    });
  };
  api('graphql.json', { data: {} });
  // biome-ignore lint/security/noSecrets: a fixture file name, not a secret.
  api('graphql#RepositoryId.json', { data: { repository: { id: 'R_1' } } });
  api('graphql#PullRequestCreate.json', { data: { createPullRequest: { pullRequest: { url: `https://github.com/${repo}/pull/40` } } } });
  // biome-ignore lint/security/noSecrets: a fixture file name, not a secret.
  api('graphql#EnableAutoMerge.json', { data: { enablePullRequestAutoMerge: { pullRequest: { number: 40 } } } });
  api('graphql#IssuePullRequestMap.json', { data: { repository: { open: { nodes: [] }, recent: { nodes: [] } } } });
  openPulls(open);
  fixture.write('pulls/40.json', listed({ number: 40, ref: BRANCH, sha: '' }));
  fixture.write('issues/40/comments.json', []);
  fixture.write('issues/12/comments.json', []);
  fixture.write('issues.json', issue ? [issue] : []);
  if (issue) {
    fixture.write('issues/12.json', issue);
  }
  // What GitHub lists for `head=<owner>:issue-12`, which tf reads to tell whether the branch has a pull request.
  const branchPulls = (pulls: BranchPull[]) => fixture.write(`pulls?head=thekevinscott:${BRANCH}&state=all.json`, pulls.map(branchPull));
  branchPulls([]);
  // The recent list, newest first, from which tf learns a pull request merged or closed.
  const recent = (pulls: BranchPull[]) => fixture.write('pulls?state=all&sort=updated.json', pulls.map(branchPull));
  recent([]);
  return { origin, checkout, fixture, openPulls, branchPulls, recent };
};

// tf's store copy of pull request #40 from issue-12, as its loop writes it from GitHub (#2694). The pull request machine
// learns from it that the pull request merged or closed (#3388).
export const storePull = (checkout: string, { sha, state }: { sha: string; state: 'open' | 'closed' | 'merged' }) => {
  const dir = path.join(checkout, '.twilightfactory', 'pull-requests');
  mkdirSync(dir, { recursive: true });
  const record = {
    number: 40,
    title: 'Pull request 40',
    body: '',
    url: `https://github.com/${repo}/pull/40`,
    author: 'thekevinbot',
    head: BRANCH,
    base: 'main',
    headSha: sha,
    state,
    createdAt: '2026-11-30T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    mergedAt: state === 'merged' ? '2026-12-01T00:00:00Z' : null,
    mergeCommit: null,
    fixes: [12],
    comments: [],
  };
  writeFileSync(path.join(dir, '40.json'), `${JSON.stringify(record, null, 2)}\n`);
};

// The issue's worktree, as tf creates it, on a new branch from origin/main.
export const worktree = (checkout: string) => {
  const dir = path.join(checkout, '.worktrees', BRANCH);
  git(checkout, 'worktree', 'add', '-q', dir, '-b', BRANCH, 'origin/main');
  mkdirSync(path.join(dir, '.state'), { recursive: true });
  writeFileSync(path.join(dir, '.state', '.gitignore'), '*\n');
  return dir;
};

export const ISSUE_STATE = '.state/agent/agent.json';
export const PR_STATE = '.state/pr/agent.json';

export const writeState = (dir: string, file: string, state: object) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), JSON.stringify(state));
};

export const readState = (dir: string, file: string) => {
  try {
    return JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as Record<string, unknown>;
  } catch {
    // No state file.
  }
};

export const change = (dir: string, file: string, text: string, ...message: string[]) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
  git(dir, 'add', file);
  git(dir, 'commit', '-q', ...message.flatMap(line => ['-m', line]));
  return git(dir, 'rev-parse', 'HEAD');
};

export const remoteHead = (origin: string, branch: string) => {
  try {
    return git(origin, 'rev-parse', '-q', '--verify', `refs/heads/${branch}`);
  } catch {
    return '';
  }
};

export const operation = (request: Sent) =>
  new URL(request.url).pathname === '/graphql' ? /(?:query|mutation)\s+(?<name>\w+)/.exec(String(bodyOf(request).query ?? ''))?.groups?.name : undefined;

const DELIVERY = new Set(['RepositoryId', 'PullRequestCreate', 'EnableAutoMerge', 'MergePullRequest', 'MarkReady']);

// The GraphQL calls of delivery, in order, without the loop's own reads.
export const deliveryCalls = (sent: Sent[]) => sent.map(operation).filter(name => name !== undefined && DELIVERY.has(name));

export interface Created {
  repositoryId: string;
  headRefName: string;
  baseRefName: string;
  title: string;
  body: string;
  draft: boolean;
}

export const created = (sent: Sent[]) =>
  sent.filter(request => operation(request) === 'PullRequestCreate').map(request => (bodyOf(request).variables as { input: Created }).input);

const pathname = (request: Sent) => new URL(request.url).pathname.replace(`/repos/${repo}`, '');

export const sentTo = (sent: Sent[], method: string, route: string) =>
  sent.filter(request => request.method === method && pathname(request) === route).map(request => bodyOf(request));

// The hub polls the recent pull request list on a timer, so its reads pace the loop's ticks.
export const ticks = (sent: Sent[]) => sent.filter(request => request.method === 'GET' && request.url.includes('sort=updated')).length;

// Waits out `count` more ticks, so whatever tf would still do has had its chance.
export const moreTicks = async (sent: () => Sent[], count = 3) => {
  const at = ticks(sent());
  // biome-ignore lint/suspicious/noMisplacedAssertion: called only from inside tests.
  await expect.poll(() => ticks(sent()), poll).toBeGreaterThanOrEqual(at + count);
};

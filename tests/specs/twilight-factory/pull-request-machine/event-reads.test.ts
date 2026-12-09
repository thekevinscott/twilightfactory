/**
 * The pull request machine takes what gh's events carry instead of reading it again on every tick, which saves rate
 * limit (#1387).
 */
import { expect, test } from 'vitest';
import { type Comment, type OpenPullRequest, tickPullRequest, tickPullRequestNumber } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { fakeGitHub, repo, type Request } from '../implementors/fakes.ts';

const pr = (extra: Partial<OpenPullRequest> = {}): OpenPullRequest => ({
  number: 40,
  nodeId: 'PR_40',
  draft: false,
  head: 'fix-thing',
  base: 'main',
  headSha: 'abc',
  url: 'https://github.com/owner/name/pull/40',
  autoMerge: true,
  labels: [],
  ...extra,
});

const listed = {
  number: 40,
  node_id: 'PR_40',
  head: { ref: 'fix-thing', sha: 'abc' },
  base: { ref: 'main' },
  html_url: 'https://github.com/owner/name/pull/40',
  draft: false,
  auto_merge: { merge_method: 'merge' },
  labels: [],
};

const github = () =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/pulls')) {
      return [listed];
    }
    if (pathname.endsWith('/graphql')) {
      return { data: { repository: { pullRequests: { nodes: [{ number: 40, mergeable: 'MERGEABLE' }] } } } };
    }
    if (/\/pulls\/\d+$/.test(pathname)) {
      return { state: 'open', mergeable_state: 'clean', ...listed };
    }
    if (pathname.endsWith('/comments')) {
      return [];
    }
    if (pathname.includes('/commits/')) {
      return { commit: { committer: { date: '2026-12-01T00:00:00Z' } } };
    }
    return {};
  });

const paths = (requests: Request[]) => requests.map(({ method, url }) => `${method} ${new URL(url).pathname}`);

/** Ticking pull request 40 by number takes its data from the list, with no single-pull-request read. */
test("A pull request's event runs its machine without reading that pull request on its own", async () => {
  const fake = github();
  expect(await tickPullRequestNumber({ github: fake.github, repo, cwd: '.' }, 40)).toBe('WAIT');
  expect(paths(fake.requests).filter(line => /\/pulls\/\d+$/.test(line))).toEqual([]);
});

/** Comments are read on the first tick only. A comment added from an event still sends the pull request to an agent. */
test("A pull request's comments are read once, and later ones come from events", async () => {
  const fake = github();
  const comments = new Map<number, Comment[]>();
  const tick = { github: fake.github, repo, cwd: '.', comments };
  expect(await tickPullRequest(tick, pr())).toBe('WAIT');
  expect(await tickPullRequest(tick, pr())).toBe('WAIT');
  expect(paths(fake.requests).filter(line => line.endsWith('/comments'))).toHaveLength(1);
  comments.get(40)?.push({ body: 'Please rename it', createdAt: '2026-12-02T00:00:00Z' });
  expect(await tickPullRequest(tick, pr({ autoMerge: false }))).toBe('AGENT');
  expect(paths(fake.requests).filter(line => line.endsWith('/comments'))).toHaveLength(1);
});

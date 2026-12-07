import { expect, test } from 'vitest';
import { type OpenPullRequest, tickPullRequest, tickPullRequests } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { fakeGitHub, repo, type Request } from '../implementors/fakes.ts';

// #977: Kevin approving a draft's review marks it ready and turns auto-merge on; until then the draft waits.

const draft = (extra: Partial<OpenPullRequest> = {}): OpenPullRequest => ({
  number: 41,
  nodeId: 'PR_41',
  draft: true,
  head: 'issue-977',
  base: 'main',
  headSha: 'abc',
  url: 'https://github.com/owner/name/pull/41',
  autoMerge: false,
  labels: [],
  ...extra,
});

const review = (state: string, submittedAt: string, type = 'User') => ({ state, submitted_at: submittedAt, user: { login: 'someone', type } });

const github = (reviews: object[]) =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/reviews')) { return reviews; }
    if (pathname.endsWith('/comments')) { return []; }
    if (pathname.endsWith('/pulls')) {
      return [{ number: 41, node_id: 'PR_41', head: { ref: 'issue-977', sha: 'abc' }, base: { ref: 'main' }, html_url: 'u', draft: true, auto_merge: null, labels: [] }];
    }
    return {};
  });

const mutations = (requests: Request[]) => requests.filter(({ url }) => url.endsWith('/graphql')).map(({ body }) => String(body?.query));

test('A draft whose latest review is an approval is marked ready, then set to auto-merge', async () => {
  const fake = github([review('CHANGES_REQUESTED', '2026-12-04T21:00:00Z'), review('APPROVED', '2026-12-04T21:16:00Z'), review('COMMENTED', '2026-12-04T21:20:00Z')]);
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, draft())).toBe('SET_TO_AUTOMERGE');
  const [ready, autoMerge] = mutations(fake.requests);
  expect(ready).toMatch(/markPullRequestReady/);
  expect(autoMerge).toMatch(/enablePullRequestAutoMerge/);
});

test('A draft whose approval was followed by a request for changes waits', async () => {
  const fake = github([review('APPROVED', '2026-12-04T21:16:00Z'), review('CHANGES_REQUESTED', '2026-12-04T21:28:00Z')]);
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, draft())).toBe('WAIT');
  expect(mutations(fake.requests)).toEqual([]);
});

test('A draft with no review waits', async () => {
  const fake = github([]);
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, draft())).toBe('WAIT');
  expect(mutations(fake.requests)).toEqual([]);
});

test("A bot's approval does not mark a draft ready", async () => {
  const fake = github([review('APPROVED', '2026-12-04T21:16:00Z', 'Bot')]);
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, draft())).toBe('WAIT');
});

test('tf ticks open drafts, so an approved one is marked ready and set to auto-merge', async () => {
  const fake = github([review('APPROVED', '2026-12-04T21:16:00Z')]);
  await tickPullRequests({ github: fake.github, repo, cwd: '.' }, (_number, error) => { throw error; });
  const queries = mutations(fake.requests);
  expect(queries.some(query => /markPullRequestReady/.test(query))).toBe(true);
  expect(queries.some(query => /enablePullRequestAutoMerge/.test(query))).toBe(true);
});

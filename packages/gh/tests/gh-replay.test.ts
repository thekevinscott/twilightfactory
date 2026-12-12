/**
 * The twilight-gh client's reads and writes, each replayed through the proxy against a recorded GitHub fixture (#53).
 */
import * as gh from '../src/index.js';
import { expect, test } from 'vitest';

const repo = 'thekevinscott/twilightfactory';
const api = `https://api.github.com/repos/${repo}`;
const workflow = `${api}/actions/workflows/tests.yml`;

type Options = NonNullable<Parameters<typeof gh.client>[1]>;

const call = async <A extends unknown[], T>(
  fixture: string,
  fn: (github: ReturnType<typeof gh.client>, repo: string, ...args: A) => Promise<T>,
  args = [] as unknown[] as A,
  { token = 'gho_gh', options = {} as Options } = {},
) => {
  const session = globalThis.proxySession(`gh/${fixture}`);
  const requests = () => session.requests.map(({ body, ...entry }) => ({ ...entry, body: body ? JSON.parse(body) : undefined }));
  try {
    const value = await fn(gh.client(token, { ...options, request: { fetch: session.fetch } }), repo, ...args);
    return { value: value ?? null, error: undefined, requests: requests() };
  } catch (error) {
    const { status, message } = error as { status?: number; message: string };
    return { value: undefined, error: { status: status ?? null, message }, requests: requests() };
  }
};

// The first value GH's event of `type` carries, as the machine's input reads it (#671).
const event =
  <K extends keyof gh.GHEvents>(type: K) =>
  async (github: ReturnType<typeof gh.client>, eventRepo: string) => {
    const hub = new gh.GH({ github, repo: eventRepo, onError: () => undefined });
    const values = gh.stream(hub, type);
    try {
      return (await values.next()).value;
    } finally {
      await values.return?.();
      await hub.stop();
    }
  };
const lastRun = event('main.run');
const lastMeasuredRun = event('main.measured_run');
const redKind = async (github: ReturnType<typeof gh.client>, eventRepo: string) => {
  const red = await event('main.red_run')(github, eventRepo);
  return red ? gh.runKind(red) : null;
};

const run = (id: number, displayTitle: string, extra: Record<string, string> = {}) => ({
  id,
  status: 'completed',
  conclusion: 'success',
  createdAt: `2026-11-24T${id}:00:00Z`,
  // biome-ignore lint/security/noSecrets: a fake sha
  headSha: 'abcdef0123456789',
  displayTitle,
  url: `https://github.com/${repo}/actions/runs/${id}`,
  ...extra,
});

/** Every request must carry the token, or GitHub answers as an anonymous caller with a far lower rate limit. */
test.skip('It sends the token in the authorization header', async () => {
  const { requests } = await call('runs', lastRun, [], { token: 'gho_sent' });
  expect(requests.map(request => request.authorization)).toEqual(['token gho_sent']);
});

/** Options such as a GitHub Enterprise base URL must reach Octokit, not be dropped by the wrapper. */
test.skip('It passes client options through to Octokit', async () => {
  const { requests } = await call('enterprise', lastRun, [], { options: { baseUrl: 'https://ghe.example.com/api/v3' } });
  expect(requests.map(request => request.url)).toEqual([
    `https://ghe.example.com/api/v3/repos/${repo}/actions/workflows/tests.yml/runs?branch=main&per_page=100`,
  ]);
});

/** main's last run comes from one list call on tests.yml, filtered to main. */
test.skip('It returns the newest run of tests.yml on main', async () => {
  const { value, requests } = await call('runs', lastRun);
  expect(value).toEqual(run(14, 'Tests (plain)', { headSha: '1414141414141414' }));
  expect(requests.map(request => request.url)).toEqual([`${workflow}/runs?branch=main&per_page=100`]);
});

/** A run in progress has no conclusion yet, and the empty string is how the machines read that. */
test.skip('It returns an unfinished run with an empty conclusion', async () => {
  const { value } = await call('in-progress', lastRun);
  expect(value).toEqual(run(20, 'Tests (plain)', { status: 'in_progress', conclusion: '' }));
});

/** A cancelled or skipped run says nothing about main, so the last run is the newest one that passed or failed. */
test.skip('It skips runs that ended without passing or failing when finding the last run', async () => {
  expect((await call('untested', lastRun)).value).toEqual(run(13, 'Tests (plain)', { conclusion: 'failure', headSha: '1313131313131313' }));
});

/** A new repository has no runs; that reads as null, not an error. */
test.skip('It returns no last run when tests.yml has never run', async () => {
  expect((await call('no-runs', lastRun)).value).toBeNull();
});

/** Measured runs carry the timing numbers, so they are found apart from plain ones, in the same single call. */
test.skip('It returns the newest measured run among the last 100', async () => {
  const { value, requests } = await call('runs', lastMeasuredRun);
  expect(value).toEqual(run(12, 'Tests (measured)', { headSha: '1212121212121212' }));
  expect(requests.map(request => request.url)).toEqual([`${workflow}/runs?branch=main&per_page=100`]);
});

/** A cancelled measured run has no numbers, so it is passed over. */
test.skip('It skips measured runs that ended without passing or failing', async () => {
  expect((await call('untested', lastMeasuredRun)).value).toEqual(run(12, 'Tests (measured)', { headSha: '1212121212121212' }));
});

/** With no measured run in the window, there is no timing baseline to compare against. */
test.skip('It returns no measured run when only plain runs exist', async () => {
  expect((await call('plain-runs', lastMeasuredRun)).value).toBeNull();
});

/** A new repository has no measured runs either. */
test.skip('It returns no measured run when tests.yml has never run', async () => {
  expect((await call('no-runs', lastMeasuredRun)).value).toBeNull();
});

/** main's head comes from one commits call. */
test.skip('It returns the sha of HEAD', async () => {
  const { value, requests } = await call('head', event('main.head'));
  // biome-ignore lint/security/noSecrets: a fake sha
  expect(value).toBe('feedface00112233445566778899aabbccddeeff');
  expect(requests.map(request => request.url)).toEqual([`${api}/commits/HEAD`]);
});

/** An open issue labeled red marks main as failing. */
test.skip('It finds an open red issue', async () => {
  const { value, requests } = await call('red-issue', event('main.red_issues'));
  expect(value).toEqual([7]);
  expect(requests.map(request => request.url)).toEqual([`${api}/issues?labels=red&state=open&per_page=100`]);
});

/** GitHub's issues list includes pull requests, so a pull request labeled red must not count as a red issue. */
test.skip('It ignores a pull request labeled red', async () => {
  expect((await call('red-pull-request', event('main.red_issues'))).value).toEqual([]);
});

/** With no red issue open, the list is empty rather than null. */
test.skip('It reports no red issue when none is open', async () => {
  expect((await call('no-red-issue', event('main.red_issues'))).value).toEqual([]);
});

/** The dispatch carries the run kind as a workflow input, on main. */
test.skip('It dispatches tests.yml on main with the kind', async () => {
  const { value, error, requests } = await call('dispatch', gh.startRun, ['measured']);
  expect(error).toBeUndefined();
  expect(value).toBeNull();
  expect(requests.map(({ method, url, body }) => ({ method, url, body }))).toEqual([
    { method: 'POST', url: `${workflow}/dispatches`, body: { ref: 'main', inputs: { kind: 'measured' } } },
  ]);
});

/** The issue names main's short sha and links the failed run. */
test.skip('It files a red issue for a failed run', async () => {
  const failed = run(42, 'Tests (plain)', { conclusion: 'failure' });
  const { error, requests } = await call('file-issue', gh.fileIssue, [failed]);
  expect(error).toBeUndefined();
  expect(requests.map(({ method, url, body }) => ({ method, url, body }))).toEqual([
    {
      method: 'POST',
      url: `${api}/issues`,
      body: { labels: ['red'], title: 'main is red at abcdef0', body: `Tests (plain) failed: https://github.com/${repo}/actions/runs/42` },
    },
  ]);
});

/** A fix to a measured failure has to be confirmed by a measured run, so the kind follows the failed run. */
test.skip('It gives the kind to confirm a fix with when the newest red run was measured', async () => {
  const { value, requests } = await call('red-measured', redKind);
  expect(value).toBe('measured');
  expect(requests.map(({ method, url }) => ({ method, url }))).toEqual([{ method: 'GET', url: `${workflow}/runs?branch=main&per_page=100` }]);
});

/** A plain failure is confirmed by a plain run. */
test.skip('It gives the kind to confirm a fix with when the newest red run was plain', async () => {
  expect((await call('red-plain', redKind)).value).toBe('plain');
});

/** Cancelled or skipped runs in between don't hide the failure behind them. */
test.skip('It finds the newest failed run past runs that never finished testing', async () => {
  expect((await call('untested', redKind)).value).toBe('plain');
});

/** With no failed run, there is nothing to confirm, and one list call is all it takes. */
test.skip('It finds no red run when no run is red', async () => {
  const { value, requests } = await call('no-red', redKind);
  expect(value).toBeNull();
  expect(requests.map(request => request.method)).toEqual(['GET']);
});

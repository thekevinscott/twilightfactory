/**
 * Every request the gh client sends names its path in `x-tf-path`: read, write or event. The test proxy uses it to tell gh's own polls apart from direct reads (#1396).
 */
import * as gh from '../src/index.js';
import { expect, test } from 'vitest';

const repo = 'thekevinscott/twilightfactory';

const recorder = () => {
  const sent: { url: string; path: string | null }[] = [];
  const fetch = async (url: string, init: RequestInit = {}) => {
    sent.push({ url, path: new Headers(init.headers).get('x-tf-path') });
    const { pathname } = new URL(url);
    const bodies: [boolean, unknown][] = [
      [pathname.endsWith('/comments'), []],
      [pathname === '/graphql', { data: {} }],
      [true, { sha: 'abc' }],
    ];
    const body = bodies.find(([matches]) => matches)?.[1];
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { sent, github: gh.client(`gho_path_${Math.random()}`, { request: { fetch } }) };
};

// Each path and header once, in the order first sent: a poll may run again before the test stops it.
const paths = (sent: { url: string; path: string | null }[]) => [...new Set(sent.map(({ url, path }) => `${new URL(url).pathname} ${path}`))];

/** Reads outside gh's events are allowed only at audited call sites, so they must be marked as reads. */
test.skip('A plain function read sends x-tf-path read', async () => {
  const { sent, github } = recorder();
  await gh.issueComments(github, repo, 1);
  expect(sent.map(({ path }) => path)).toEqual(['read']);
});

/** Writes are counted apart from reads, whether REST or GraphQL. */
test.skip('A REST write and a GraphQL mutation send x-tf-path write', async () => {
  const { sent, github } = recorder();
  await gh.commentOnIssue(github, repo, 1, 'hi');
  await gh.markReady(github, 'PR_1');
  expect(sent.map(({ path }) => path)).toEqual(['write', 'write']);
});

/** A read made inside an event listener is still a direct read, so it must not inherit the poll's event path. */
test.skip("A GH poll sends x-tf-path event, and a read in the poll's listener sends read", async () => {
  const { sent, github } = recorder();
  const hub = new gh.GH({ github, repo, interval: 3_600_000, onError: () => undefined });
  const heard = new Promise<void>(resolve => {
    hub.on('main.head', async () => {
      await gh.issueComments(github, repo, 1);
      resolve();
    });
  });
  await heard;
  await hub.stop();
  expect(paths(sent)).toEqual([`/repos/${repo}/commits/HEAD event`, `/repos/${repo}/issues/1/comments read`]);
});

/** The same holds for the shared subscription polls. */
test.skip("A subscription's poll sends x-tf-path event, and a read in its listener sends read", async () => {
  const { sent, github } = recorder();
  const hub = gh.subscriptions({ github: async () => github, repo });
  const heard = new Promise<void>(resolve => {
    hub.subscribe(gh.headEndpoint, 10, async () => {
      await gh.issueComments(github, repo, 1);
      resolve();
    });
  });
  await heard;
  hub.stop();
  expect(paths(sent)).toEqual([`/repos/${repo}/commits/HEAD event`, `/repos/${repo}/issues/1/comments read`]);
});

/** The same holds for an endpoint cache's poll. */
test.skip("An endpoint cache's poll sends x-tf-path event, and a read in its callback sends read", async () => {
  const { sent, github } = recorder();
  const cache = gh.endpointCache({ github: async () => github, repo });
  const heard = new Promise<void>(resolve => {
    cache.subscribe(
      gh.headEndpoint,
      async () => {
        await gh.issueComments(github, repo, 1);
        resolve();
      },
      { interval: 3_600_000 },
    );
  });
  await heard;
  cache.stop();
  expect(paths(sent)).toEqual([`/repos/${repo}/commits/HEAD event`, `/repos/${repo}/issues/1/comments read`]);
});

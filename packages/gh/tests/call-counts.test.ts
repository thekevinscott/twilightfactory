/** tf and every agent share one token's rate limit, so tf counts the calls that cost it, by kind, to show where the budget goes (#1114). */
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import * as gh from '../src/index.js';

// Counts last for the process, and the repeat check reruns each test in the same one.
const token = () => `token-calls-${randomUUID()}`;

const github = () => {
  const etag = '"same"';
  const fetch = async (url: string, init: { headers: Record<string, string> }) => {
    if (url.endsWith('/commits/HEAD') && init.headers['if-none-match'] === etag) {
      return new Response(null, { status: 304 });
    }
    return Response.json({ data: {} }, { headers: { etag } });
  };
  return fetch as unknown as typeof globalThis.fetch;
};

/** Only calls that cost rate limit count. A 304 is free, so an unchanged poll adds nothing. */
test.skip('tf counts the GitHub calls that cost rate limit, by kind', async () => {
  const name = token();
  const client = gh.client(name, { request: { fetch: github() } });
  await client.request('GET /repos/o/r/pulls');
  await client.request('GET /repos/o/r/pulls/1');
  await client.request('GET /repos/o/r/issues');
  await client.request('POST /repos/o/r/issues/1/comments', { body: 'hi' });
  await client.request('GET /repos/o/r/actions/workflows/tests.yml/runs');
  await client.graphql('query { viewer { login } }');
  await client.request('GET /repos/o/r/commits/HEAD');
  // Unchanged, so GitHub answers 304, which is free.
  await client.request('GET /repos/o/r/commits/HEAD');
  expect(gh.takeCalls(name)).toEqual({ pr: 2, issue: 2, run: 1, graphql: 1, other: 1 });
  expect(gh.takeCalls(name)).toEqual({ pr: 0, issue: 0, run: 0, graphql: 0, other: 0 });
});

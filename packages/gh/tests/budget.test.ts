/** Specs for the time budget that tf state's GitHub requests share, so a slow GitHub can't stall a read past the mod's limit (#838). */
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import * as gh from '../src/index.js';

const stalls = () => {
  const calls: string[] = [];
  const fetch = (url: string, init?: RequestInit) => {
    calls.push(url);
    return new Promise<never>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    });
  };
  return { calls, fetch };
};

/** Requests in a row get one 20s budget between them, not 8s and a retry each, so a stalled GitHub fails the read in time. */
test.skip('requests in a row that all stall share one budget instead of 2 tries each (#838)', { timeout: 5000 }, async () => {
  const github = stalls();
  const client = gh.client(randomUUID(), { request: { fetch: github.fetch } }, { paced: false, timeout: 200, budget: 300 });
  const started = Date.now();
  for (const path of ['/a', '/b', '/c']) {
    await expect(client.request(`GET ${path}`)).rejects.toThrow();
  }
  expect(Date.now() - started).toBeLessThan(1000);
  expect(github.calls).toEqual(['https://api.github.com/a', 'https://api.github.com/a']);
});

/** Waiting out a secondary rate limit would blow the budget, so a client with a timeout fails at once. */
test.skip('a client with a timeout fails a secondary rate limit at once instead of waiting to retry it (#838)', { timeout: 5000 }, async () => {
  const calls: string[] = [];
  const fetch = async (url: string) => {
    calls.push(url);
    return Response.json(
      { message: 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.' },
      { status: 403, headers: { 'retry-after': '60' } },
    );
  };
  const started = Date.now();
  const client = gh.client(randomUUID(), { request: { fetch } }, { paced: false, timeout: 5000 });
  await expect(client.request('GET /a')).rejects.toMatchObject({ status: 403 });
  expect(Date.now() - started).toBeLessThan(1000);
  expect(calls).toEqual(['https://api.github.com/a']);
});

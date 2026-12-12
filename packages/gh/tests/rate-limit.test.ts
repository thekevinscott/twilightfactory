/** Specs for pausing GitHub calls on a rate limit until it resets, instead of spending more of the shared limit on errors (#333). */
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import * as gh from '../src/index.js';

const limited = (reset: number) => {
  const calls: string[] = [];
  const fetch = async (url: string) => {
    calls.push(url);
    return Response.json(
      { message: 'API rate limit exceeded for user ID 1.' },
      { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) } },
    );
  };
  return { calls, fetch };
};

// The pause lasts for the process, and the repeat check reruns each test in the same one.
const token = (name: string) => `${name}-${randomUUID()}`;

const ok = () => {
  const calls: string[] = [];
  const fetch = async (url: string) => {
    calls.push(url);
    return Response.json({});
  };
  return { calls, fetch };
};

/** Every client sharing a token shares its limit, so all of them pause and none calls GitHub until the reset. */
test.skip('a rate limit pauses every client of that token until the reset, without calling GitHub', async () => {
  const reset = Math.ceil(Date.now() / 1000) + 600;
  const github = limited(reset);
  const paused = token('token-paused');
  await expect(gh.client(paused, { request: { fetch: github.fetch } }).request('GET /a')).rejects.toMatchObject({
    name: 'RateLimitError',
    reset: new Date(reset * 1000),
  });
  await expect(gh.client(paused, { request: { fetch: github.fetch } }).request('GET /b')).rejects.toMatchObject({
    name: 'RateLimitError',
  });
  expect(github.calls).toEqual(['https://api.github.com/a']);
});

/** Limits are per token, so a pause on one doesn't hold up clients of another. */
test.skip('a rate limit on one token does not pause another', async () => {
  const reset = Math.ceil(Date.now() / 1000) + 600;
  await expect(gh.client(token('token-one'), { request: { fetch: limited(reset).fetch } }).request('GET /a')).rejects.toMatchObject({
    name: 'RateLimitError',
  });
  const other = ok();
  await gh.client(token('token-two'), { request: { fetch: other.fetch } }).request('GET /a');
  expect(other.calls).toEqual(['https://api.github.com/a']);
});

/** The pause ends on its own at the reset, with no restart. */
test.skip('calls go through again once the reset has passed', async () => {
  const reset = Math.ceil(Date.now() / 1000) - 5;
  const reused = token('token-reset');
  await expect(gh.client(reused, { request: { fetch: limited(reset).fetch } }).request('GET /a')).rejects.toMatchObject({
    name: 'RateLimitError',
  });
  const after = ok();
  await gh.client(reused, { request: { fetch: after.fetch } }).request('GET /a');
  expect(after.calls).toEqual(['https://api.github.com/a']);
});

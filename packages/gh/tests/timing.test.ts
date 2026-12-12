/** Specs for the one generic watcher definition that owns each event's poll interval, backoff and retries (#673). */
import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { definitions } from '../src/definitions.js';
import * as gh from '../src/index.js';
import { repo, secret, setup } from './fake-pulls.js';

const sleep = (ms: number) =>
  new Promise(resolve => {
    setTimeout(resolve, ms);
  });

// Answers every request with `status`, with `headers`.
const failing = (status: number, headers: Record<string, string> = {}) => {
  const requests: string[] = [];
  const fetch = async (url: string) => {
    requests.push(url);
    return Response.json({ message: 'no' }, { status, headers });
  };
  return { github: gh.client(`token-timing-${Math.random()}`, { request: { fetch } }), requests };
};

/** Some events need a faster poll than the default, and each can set its own. */
test.skip("an event's own interval overrides the default", async () => {
  const { hub, requests } = setup({ interval: 60_000, intervals: { 'pull_request.opened': 5 } });
  hub.on('pull_request.opened', () => undefined);
  await sleep(100);
  await hub.stop();
  expect(requests.length).toBeGreaterThanOrEqual(2);
});

/** Failed polls wait longer each time, so a GitHub outage doesn't burn the rate limit. */
test.skip('failed polls back off', async () => {
  const github = failing(404);
  const hub = new gh.GH({ github: github.github, repo, secret, interval: 5, onError: () => undefined });
  hub.on('pull_request.opened', () => undefined);
  await sleep(150);
  await hub.stop();
  // Without backoff a 5ms interval polls about thirty times here; doubling from 5ms polls four.
  expect(github.requests.length).toBeGreaterThan(0);
  expect(github.requests.length).toBeLessThanOrEqual(6);
});

/** One good poll ends the backoff, so tf goes back to its normal pace. */
test.skip('polls return to the interval after a success', async () => {
  const requests: string[] = [];
  const fetch = async (url: string) => {
    requests.push(url);
    return requests.length <= 3 ? Response.json({}, { status: 404 }) : Response.json([]);
  };
  const github = gh.client(`token-timing-${Math.random()}`, { request: { fetch } });
  const hub = new gh.GH({ github, repo, secret, interval: 5, onError: () => undefined });
  hub.on('pull_request.opened', () => undefined);
  await vi.waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(4));
  const recovered = requests.length;
  await sleep(150);
  await hub.stop();
  // Still backing off, the next waits would be 40ms and 80ms: two polls at most.
  expect(requests.length - recovered).toBeGreaterThan(3);
});

/** A rate-limited poll waits until GitHub's reset time instead of trying again and failing. */
test.skip('a rate-limited poll waits for the reset', async () => {
  const reset = Math.ceil(Date.now() / 1000) + 600;
  const github = failing(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) });
  const onError = vi.fn();
  const hub = new gh.GH({ github: github.github, repo, secret, interval: 5, onError });
  hub.on('pull_request.opened', () => undefined);
  await sleep(100);
  await hub.stop();
  expect(onError).toHaveBeenCalledTimes(1);
  expect(onError).toHaveBeenCalledWith(expect.objectContaining({ name: 'RateLimitError' }));
});

/** The README's event table must match what gh.on supports. Biome pads the table's cells, so the check allows for it (#1831). */
test.skip('the readme lists every event gh.on supports', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const types = definitions.flatMap(define => define().types);
  expect(types.length).toBeGreaterThan(0);
  for (const type of types) {
    expect(readme).toMatch(new RegExp(`^\\| \`${type.replace('.', '\\.')}\` *\\|`, 'm'));
  }
});

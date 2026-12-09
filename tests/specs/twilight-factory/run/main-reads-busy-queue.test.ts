/**
 * main's reads jump the GitHub client's queue. With few calls left, the pool spaces calls out, and many agents' reads fill its queue (#1848).
 */
import * as gh from 'twilight-gh';
import { afterEach, expect, test, vi } from 'vitest';
import { mainInputs, readState } from '../../../../packages/twilight-factory/src/current-state.ts';

const REPO = 'thekevinscott/twilightfactory';
const HOUR_MS = 60 * 60 * 1000;
const TOKEN = 'gho_main_busy_queue';

afterEach(() => {
  vi.unstubAllEnvs();
});

/** 100 calls are left over 30s, one every 300ms, and 100 other reads are queued ahead. main's urgent client must still read the failed run within one tick (#1848). */
test("A failed run on main reads as failing within one tick while the client's queue is busy with other reads", async () => {
  vi.stubEnv('TF_INPUT_WAIT_MS', '5000');
  const session = proxySession('run/red-main');
  // 100 calls left over the 30s to the reset: one call every 300ms.
  const reset = String(Math.ceil(Date.now() / 1000) + 30);
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const answer = await session.fetch(input, init);
    const headers = new Headers(answer.headers);
    headers.set('x-ratelimit-limit', '5000');
    headers.set('x-ratelimit-remaining', '100');
    headers.set('x-ratelimit-reset', reset);
    const body = [204, 304].includes(answer.status) ? null : await answer.arrayBuffer();
    return new Response(body, { status: answer.status, statusText: answer.statusText, headers });
  };
  const loop = gh.client(TOKEN, { request: { fetch } });
  await loop.rest.repos.getCommit({ owner: 'thekevinscott', repo: 'twilightfactory', ref: 'HEAD' });
  // Other work queued ahead of main's reads: 30s of calls at this pace.
  void Array.from({ length: 100 }, (_, index) =>
    loop.rest.pulls.get({ owner: 'thekevinscott', repo: 'twilightfactory', pull_number: index + 1 }).catch(() => undefined),
  );
  const main = gh.client(TOKEN, { request: { fetch } }, { urgent: true });
  const inputs = mainInputs(main, REPO, HOUR_MS, () => undefined);
  try {
    await expect(readState(main, REPO, inputs.first)).resolves.toMatchObject({ state: 'STOP', failing: true });
  } finally {
    await inputs.stop();
  }
}, 60_000);

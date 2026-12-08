import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as gh from 'twilight-gh';
import { afterEach, expect, test, vi } from 'vitest';
import { mainInputs, readState } from '../../../../packages/twilight-factory/src/current-state.ts';

const REPO = 'thekevinscott/twilightfactory';
const HOUR_MS = 60 * 60 * 1000;
const TOKEN = 'gho_main_busy_queue';

afterEach(() => {
  vi.unstubAllEnvs();
});

// #1848: with few calls left, the pool spaces its calls out, and many agents' reads fill its queue. A failed run on main
// with no red issue open must still reach FILE_ISSUE within one tick.
test("A failed run on main reaches FILE_ISSUE within one tick while the client's queue is busy with other reads", async () => {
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
  const cwd = mkdtempSync(path.join(tmpdir(), 'tf-main-busy-'));
  try {
    await expect(readState(main, REPO, cwd, inputs.first)).resolves.toMatchObject({ state: 'FILE_ISSUE' });
  } finally {
    await inputs.stop();
  }
}, 60_000);

import { describe, expect, test } from 'vitest';
import * as script from '../../../.github/scripts/main-is-green.mjs';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// A burst of gate runs spent the workflow token's limit, and the fix PR's gate died before it dispatched tests.yml (#1790).
describe('A rate-limited gate run on a run-ci pull request', () => {
  test('waits out the limit and still dispatches the head’s tests.yml run', async () => {
    const reset = 1_800_000_000;
    let limited = true;
    let dispatched = false;
    const waits: number[] = [];
    const routes: Record<string, () => Response> = {
      'POST /actions/workflows/tests.yml/dispatches': () => {
        dispatched = true;
        return new Response(null, { status: 204 });
      },
      'GET /actions/workflows/tests.yml/runs': () => json({ workflow_runs: dispatched ? [{ id: 9, status: 'queued' }] : [] }),
      'GET /actions/workflows/tests.yml': () => json({ id: 1 }),
      'GET /issues/5/labels': () => json([{ name: 'run-ci' }]),
      'GET /pulls/5/files': () => json([{ filename: 'src/fix.ts' }]),
    };
    const fetch = async (url: string, init: { method?: string } = {}) => {
      if (limited) {
        limited = false;
        return new Response('{"message":"API rate limit exceeded for installation ID 1."}', {
          status: 403,
          headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) },
        });
      }
      const route = routes[`${init.method ?? 'GET'} ${new URL(url).pathname.replace('/repos/o/r', '')}`];
      return route ? route() : json({ message: 'Not Found' }, 404);
    };

    const result = await script.gate?.({
      env: { GH_TOKEN: 't', REPO: 'o/r', PR: '5', HEAD_SHA: 'abc', HEAD_REF: 'issue-5' },
      fetch,
      sleep: async (ms: number) => {
        waits.push(ms);
      },
      now: () => (reset - 30) * 1000,
    });

    expect(dispatched).toBe(true);
    expect(waits[0]).toBeGreaterThanOrEqual(30_000);
    expect(result).toMatchObject({ pass: false, dispatch: true });
  });
});

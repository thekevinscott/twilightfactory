/**
 * How often gh's poll reads GitHub when GitHub fails or asks for a slower pace, counted at the test proxy (#2378). tf and every
 * agent share one token's rate limit, so a poll that kept its pace against a failing or busy GitHub would spend it.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import * as gh from 'twilight-gh';
import { expect, test } from 'vitest';

const repo = 'thekevinscott/twilightfactory';
const runs = `api.github.com/repos/${repo}/actions/workflows/tests.yml/runs`;
const INTERVAL_MS = 100;
const WATCH_MS = 1700;

const fixtureFolder = (files: Record<string, string>) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-poll-'));
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), body);
  }
  return dir;
};

// Polls tests.yml's runs every INTERVAL_MS for WATCH_MS and counts the reads that reached the proxy.
const pollReads = async (dir: string, token: string) => {
  const session = proxySession(dir);
  const hub = new gh.GH({ github: gh.client(token, { request: { fetch: session.fetch } }), repo, interval: INTERVAL_MS, onError: () => undefined });
  hub.on('workflow_run.completed', () => undefined);
  await sleep(WATCH_MS);
  await hub.stop();
  return session.requests.filter(({ url }) => url.startsWith(`https://${runs}?`)).length;
};

/**
 * Every read fails with a 500, so the wait doubles after each: 200, 400 and 800ms, about four reads in 1.7s. At its own pace the
 * poll would read about seventeen times.
 */
test('A poll that keeps failing waits twice as long after each failure', async () => {
  const reads = await pollReads(fixtureFolder({ [`${runs}.500.json`]: JSON.stringify({ message: 'Server Error' }) }), 'gho_poll_backoff');
  expect(reads).toBeGreaterThanOrEqual(2);
  expect(reads).toBeLessThanOrEqual(6);
});

/**
 * GitHub's `X-Poll-Interval` names the least seconds it wants between polls. Here it asks for one, so 1.7s holds two reads, where
 * the poll's own 100ms would make about seventeen.
 */
test("A poll waits at least as long as GitHub's X-Poll-Interval asks", async () => {
  const reads = await pollReads(
    fixtureFolder({
      [`${runs}.json`]: JSON.stringify({ total_count: 0, workflow_runs: [] }),
      [`${runs}.headers.json`]: JSON.stringify({ 'x-poll-interval': '1' }),
    }),
    'gho_poll_interval',
  );
  expect(reads).toBeGreaterThanOrEqual(1);
  expect(reads).toBeLessThanOrEqual(3);
});

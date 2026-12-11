/**
 * How often tf's loop polls GitHub's issue list when GitHub fails or asks for a slower pace, counted at the test proxy (#2378).
 * tf and every agent share one token's rate limit, so a poll that kept its pace against a failing or busy GitHub would spend it.
 * Each spec measures against tf's own pull-request poll, which runs at the same interval, so a slow runner slows both.
 */
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

const API = 'https://api.github.com/repos/thekevinscott/twilightfactory';
const ISSUES = 'api.github.com/repos/thekevinscott/twilightfactory/issues';
// The pull-request poll's reads tf makes while the issue poll is measured: about two and a half seconds at 100ms.
const WINDOW = 50;

const fixture = (files: Record<string, string>) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-poll-pace-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/state/waiting', import.meta.url)), dir, { recursive: true });
  for (const [file, body] of Object.entries(files)) {
    writeFileSync(path.join(dir, file), body);
  }
  return dir;
};

// gh's polls mark their reads `event`; the pane's own reads are `read` and don't count here.
const polls = (log: string, pathname: string) =>
  requestLog(log).filter(({ url, headers }) => headers['x-tf-path'] === 'event' && url.split('?')[0] === `${API}${pathname}`).length;

// Runs tf until its pull-request poll has read WINDOW times, then counts the issue poll's reads in the same span.
const issuePollsPer = async (terminal: Parameters<typeof startTf>[0], files: Record<string, string>, token: string) => {
  const { log } = await proxyRequests();
  await startTf(terminal, { fixture: fixture(files), log, env: { GH_TOKEN: token, TF_REFRESH_MS: '200', TF_POLL_MS: '100' } });
  // biome-ignore lint/suspicious/noMisplacedAssertion: called only from inside tests.
  await expect.poll(() => polls(log, '/pulls'), { timeout: 30_000, interval: 50 }).toBeGreaterThanOrEqual(WINDOW);
  return polls(log, '/issues');
};

/**
 * Every issue list read fails with a 500, so the poll's wait doubles after each failure: about five reads while the pull-request
 * poll, at the same interval, makes fifty. Without the backoff the two would read about as often.
 */
test('A poll that keeps failing waits twice as long after each failure', async ({ terminal }) => {
  const reads = await issuePollsPer(terminal, { [`${ISSUES}.500.json`]: JSON.stringify({ message: 'Server Error' }) }, 'gho_poll_backoff');
  expect(reads).toBeGreaterThanOrEqual(2);
  expect(reads).toBeLessThanOrEqual(WINDOW / 5);
}, 60_000);

/**
 * GitHub's `X-Poll-Interval` names the least seconds it wants between polls. The issue list asks for two, so its poll reads a
 * few times while the pull-request poll makes fifty.
 */
test("A poll waits at least as long as GitHub's X-Poll-Interval asks", async ({ terminal }) => {
  const reads = await issuePollsPer(
    terminal,
    { [`${ISSUES}.json`]: '[]', [`${ISSUES}.headers.json`]: JSON.stringify({ 'x-poll-interval': '2' }) },
    'gho_poll_interval',
  );
  expect(reads).toBeGreaterThanOrEqual(1);
  expect(reads).toBeLessThanOrEqual(WINDOW / 5);
}, 60_000);

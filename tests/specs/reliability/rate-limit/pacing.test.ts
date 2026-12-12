/** tf paces its GitHub calls when few are left before the rate limit resets, rather than running out early (#409). */
import { cpSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

const REMAINING = 10;

// Every GitHub answer says only REMAINING calls are left until the reset.
const nearlySpent = (reset: number) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-pacing-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/state/waiting', import.meta.url)), dir, { recursive: true });
  const headers = { 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': String(REMAINING), 'x-ratelimit-reset': String(reset) };
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' });
  for (const file of files) {
    if (file.endsWith('.json')) {
      writeFileSync(path.join(dir, file.replace(/\.json$/, '.headers.json')), JSON.stringify(headers));
    }
  }
  return dir;
};

const isGitHub = ({ url }: { url: string }) => url.startsWith('https://api.github.com/');

type Logged = ReturnType<typeof requestLog>[number];

// Resolves once `count` GitHub calls not in `seen` have been answered.
const calls = async (next: (match: (request: Logged) => boolean) => Promise<Logged>, seen: Set<Logged>, count: number): Promise<void> => {
  if (count === 0) {
    return;
  }
  seen.add(await next(request => isGitHub(request) && !seen.has(request)));
  return calls(next, seen, count - 1);
};

/**
 * Every answer says ten calls are left with 20s to the reset. About one call every two seconds spends them in time; 200ms polling
 * unpaced would make dozens.
 */
test.skip('With few calls left it spaces GitHub calls out to last until the reset', async ({ terminal }) => {
  const reset = Math.ceil(Date.now() / 1000) + 20;
  const requests = await proxyRequests();
  const { term } = await startTf(terminal, {
    fixture: nearlySpent(reset),
    log: requests.log,
    env: { GH_TOKEN: 'gho_pacing', TF_REFRESH_MS: '200', TF_POLL_MS: '200' },
  });
  await waitForStatus(term, /tests running/);
  const since = Date.now();
  // At most six calls in 3s: the seventh comes 3s or more later. About one call every two seconds spends the 10 left over
  // the 20s to the reset; 200ms polling unpaced makes dozens.
  await calls(requests.next, new Set(requestLog(requests.log)), 7);
  expect(Date.now() - since).toBeGreaterThanOrEqual(3000);
}, 60_000);

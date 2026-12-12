/** tf on GitHub's primary rate limit: one quiet status line, no calls until the reset, and normal work after it. */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

const REPO = 'api.github.com/repos/thekevinscott/twilightfactory';
const LIMITED = [
  `${REPO}/actions/workflows/tests.yml/runs`,
  `${REPO}/actions/workflows/tests.yml`,
  `${REPO}/issues`,
  `${REPO}/pulls`,
  `${REPO}/commits/HEAD`,
  `${REPO}/releases/latest`,
  'api.github.com/graphql',
];

// Every endpoint tf reads at start answers GitHub's primary rate limit, until the test lifts it.
const rateLimited = (reset: number) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-rate-limit-'));
  for (const endpoint of LIMITED) {
    const base = path.join(dir, endpoint);
    mkdirSync(path.dirname(base), { recursive: true });
    writeFileSync(`${base}.403.json`, JSON.stringify({ message: 'API rate limit exceeded for user ID 248217931.' }));
    writeFileSync(
      `${base}.403.headers.json`,
      JSON.stringify({ 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) }),
    );
  }
  const lift = () => {
    for (const endpoint of LIMITED) {
      rmSync(`${path.join(dir, endpoint)}.403.json`);
      rmSync(`${path.join(dir, endpoint)}.403.headers.json`);
    }
    cpSync(fileURLToPath(new URL('../../../fixtures/state/tests-due', import.meta.url)), dir, { recursive: true });
  };
  return { dir, lift };
};

const isGitHub = ({ url }: { url: string }) => url.startsWith('https://api.github.com/');

type Logged = ReturnType<typeof requestLog>[number];

// When the first GitHub call not in `seen` is answered after `after`, in ms since the epoch.
const callAfter = async (next: (match: (request: Logged) => boolean) => Promise<Logged>, seen: Set<Logged>, after: number): Promise<number> => {
  seen.add(await next(request => isGitHub(request) && !seen.has(request)));
  const at = Date.now();
  return at > after ? at : callAfter(next, seen, after);
};

/**
 * Calls during a rate limit fail and burn nothing useful, and a wall of warnings hides the cause. tf waits out the reset quietly,
 * then picks up where it was.
 */
test.skip('On a rate limit it shows one status line, stops calling GitHub until the reset, and prints no warnings', async ({ terminal }) => {
  const reset = Math.ceil(Date.now() / 1000) + 8;
  const hhmm = new Date(reset * 1000).toISOString().slice(11, 16);
  const fixture = rateLimited(reset);
  const requests = await proxyRequests();
  const { term } = await startTf(terminal, {
    fixture: fixture.dir,
    log: requests.log,
    env: { GH_TOKEN: 'gho_rate_limit', TZ: 'UTC', TF_REFRESH_MS: '1000', TF_POLL_MS: '1000' },
  });
  await waitForStatus(term, `⏸ GitHub rate limit · resets ${hhmm}`);
  // Calls already under way when the status shows get a second to land; the next call waits for the reset.
  const resumed = await callAfter(requests.next, new Set(requestLog(requests.log)), Date.now() + 1000);
  expect(resumed).toBeGreaterThanOrEqual(reset * 1000 - 1000);
  await expectTerminal(term.getByText(/Warning|rate limit exceeded/i)).notToBeVisible();

  fixture.lift();
  await waitForStatus(term, /🔵\s+tests due/);
}, 60_000);

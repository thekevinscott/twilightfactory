import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, vi } from 'vitest';
import { test } from 'curtaincall/vitest';

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/red-fixer/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const isFixer = ({ url }: { url: string }) => url.startsWith('https://llm.fixture/');
const isComment = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/issues/40/comments');
const isRuns = ({ url }: { url: string }) => url.includes('/actions/workflows/tests.yml/runs');

const waitForRefreshes = async (log: string, count: number) => {
  const start = requestLog(log).filter(isRuns).length;
  await vi.waitFor(() => {
    if (requestLog(log).filter(isRuns).length < start + count) { throw new Error('too few refreshes'); }
  }, { timeout: 10_000 });
};

// As after restarts: fix PR #41 for red issue #40 is red, and #40 already carries tf's three resume comments
// from earlier tf processes. The cap counts those, so this tf asks Kevin instead of starting a fourth round.
test('When tf restarts after three resumes on the red issue, it asks Kevin instead of starting a fixer', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'red-fixer/restart-capped',
    log: requests.log,
    env: { GH_TOKEN: 'gho_restart_capped', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
  });
  const comment = await requests.next(isComment);
  expect(JSON.parse(comment.body).body).toContain('Kevin');
  await waitForRefreshes(requests.log, 10);
  expect(requestLog(requests.log).filter(isFixer)).toHaveLength(0);
  expect(requestLog(requests.log).filter(isComment)).toHaveLength(1);
}, 60_000);

// #40 already holds tf's question to Kevin from an earlier process, so this tf neither starts a fixer nor asks again.
test('When tf restarts after it already asked Kevin on the red issue, it stays quiet', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'red-fixer/restart-asked',
    log: requests.log,
    env: { GH_TOKEN: 'gho_restart_asked', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
  });
  await requests.next(({ url }) => url.includes('/issues/40/comments'));
  await waitForRefreshes(requests.log, 10);
  expect(requestLog(requests.log).filter(isFixer)).toHaveLength(0);
  expect(requestLog(requests.log).filter(isComment)).toHaveLength(0);
}, 60_000);

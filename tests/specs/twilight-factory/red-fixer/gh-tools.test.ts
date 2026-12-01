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

const asksTheModel = ({ url }: { url: string }) => url.startsWith('https://llm.fixture/');

// The fake model's first turn reads the failed run's logs with tf's tool, its second runs `gh` in bash, its third stops.
// Each turn's request carries the result of the turn before.
test('The fixer reads run logs through tf, and its bash may not run gh', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'red-fixer/gh-tools',
    log: requests.log,
    env: { GH_TOKEN: 'gho_gh_tools', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
  });
  await vi.waitFor(() => expect(requestLog(requests.log).filter(asksTheModel).length).toBeGreaterThanOrEqual(3), { timeout: 30_000, interval: 200 });
  const [, afterLogs, afterGh] = requestLog(requests.log).filter(asksTheModel);
  expect(afterLogs?.body).toContain('AssertionError: expected 3 to be 4');
  expect(afterGh?.body).toContain('tf blocks the gh CLI');
}, 45_000);

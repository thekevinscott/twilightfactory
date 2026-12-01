import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/red-fixer/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const isFixer = ({ url }: { url: string }) => url.startsWith('https://llm.fixture/');

// The main agent has no Claude login in the container, so any turn it starts prints "Not logged in".
test('The red fixer finishing does not wake the main agent', async ({ terminal }) => {
  const requests = await proxyRequests();
  const { term } = await startTf(terminal, {
    fixture: 'red-fixer/red',
    log: requests.log,
    env: { GH_TOKEN: 'gho_red', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '2000' },
  });
  await requests.next(isFixer);
  await expect(expectTerminal(term.getByText('Not logged in')).toBeVisible({ timeout: 10_000 })).rejects.toThrow();
}, 30_000);

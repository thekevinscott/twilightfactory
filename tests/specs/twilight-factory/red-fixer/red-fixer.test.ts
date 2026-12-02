import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

// The agent dir points the red-fixer subagent at a fake model served from the fixture, so no real Claude starts.
const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/red-fixer/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const isFixer = ({ url }: { url: string }) => url.startsWith('https://llm.fixture/');

test('It starts the red fixer when main is red and no red issue is open', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'red-fixer/red',
    log: requests.log,
    env: { GH_TOKEN: 'gho_red', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
  });
  const fixer = await requests.next(isFixer);
  expect(fixer.body).toContain('https://github.com/thekevinscott/twilightfactory/actions/runs/7');
});

// The fake model stops on its first turn without filing, as a fixer that hit a usage limit does (#429).
test('When the fixer ends before it files the red issue, tf starts a new one without waiting', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'red-fixer/red',
    log: requests.log,
    env: { GH_TOKEN: 'gho_red_dead', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
  });
  await requests.next(() => requestLog(requests.log).filter(isFixer).length >= 2);
  expect(requestLog(requests.log).filter(isFixer).at(-1)!.body).toContain('https://github.com/thekevinscott/twilightfactory/actions/runs/7');
}, 30_000);

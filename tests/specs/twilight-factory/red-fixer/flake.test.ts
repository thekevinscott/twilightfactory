import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/red-fixer/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const isFixer = ({ url }: { url: string }) => url.startsWith('https://llm.fixture/');

// Main's run 7 failed at merge commit aaa, whose code is the same as its branch head bbb, where run 6 passed (#437).
test('When the red run passed on the same code elsewhere, the fixer is told it is a flake, with both runs', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'red-fixer/flake',
    log: requests.log,
    env: { GH_TOKEN: 'gho_flake', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
  });
  const { body } = await requests.next(isFixer);
  expect(body).toContain('Main is red with a flake');
  expect(body).toContain('https://github.com/thekevinscott/twilightfactory/actions/runs/7');
  expect(body).toContain('https://github.com/thekevinscott/twilightfactory/actions/runs/6');
});

test('A red run with no pass on the same code is not called a flake', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'red-fixer/red',
    log: requests.log,
    env: { GH_TOKEN: 'gho_red', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
  });
  const { body } = await requests.next(isFixer);
  expect(body).toContain('https://github.com/thekevinscott/twilightfactory/actions/runs/7');
  expect(body).not.toContain('Main is red with a flake');
});

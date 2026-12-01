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

test('The fixer hears about a job that failed before its tests ran', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'red-fixer/unrun-shard',
    log: requests.log,
    env: { GH_TOKEN: 'gho_red', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
  });
  const { body } = await requests.next(isFixer);
  expect(body).toContain('tests (1/4): failed in step `Run just test --shard=1/4`');
  expect(body).toContain('tests (4/4): failed in step `Run ./.github/actions/setup-tests` before its tests ran');
  expect(body).toContain('618 jwt:expired');
  expect(body).toContain('The specs in tests (4/4) never ran, so they are unverified');
});

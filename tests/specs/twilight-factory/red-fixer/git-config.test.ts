import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

// The fake model's API key is a command that reads git config, so the fixer's request shows what git saw.
const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/red-fixer/git-config-agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const isFixer = ({ url }: { url: string }) => url.startsWith('https://llm.fixture/');

// The bot identity sets its signing key this way; without it git falls back to ~/.gitconfig.
test('The red fixer keeps git config set through GIT_CONFIG_* variables', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'red-fixer/red',
    log: requests.log,
    env: {
      GH_TOKEN: 'gho_red',
      PI_CODING_AGENT_DIR: agentDir(),
      TF_REFRESH_MS: '200',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'tf.count',
      GIT_CONFIG_VALUE_0: 'from-count',
      GIT_CONFIG_PARAMETERS: "'tf.parameters'='from-parameters'",
    },
  });
  const fixer = await requests.next(isFixer);
  expect(fixer.authorization).toBe('Bearer from-count-from-parameters');
});

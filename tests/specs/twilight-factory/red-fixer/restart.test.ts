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

interface Message { role: string; content: string | { type: string; text?: string }[] }
const text = ({ content }: Message) => (typeof content === 'string' ? content : content.map(part => part.text ?? '').join(''));

// As after a restart: red issue #40 is open from the first read, so this tf never started a fixer. Fix PR #41
// comes from fix-main, not red-7, and says `Fixes #40`; its tests.yml run 9 at its head is red.
test('When tf starts with a red fix PR and no fixer of its own, it starts a fixer on that PR', async ({ terminal }) => {
  const requests = await proxyRequests();
  await startTf(terminal, {
    fixture: 'red-fixer/restart',
    log: requests.log,
    env: { GH_TOKEN: 'gho_restart', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
  });
  const turn = await requests.next(({ url }) => url.startsWith('https://llm.fixture/'));
  const users = (JSON.parse(turn.body).messages as Message[]).filter(({ role }) => role === 'user').map(text).join('\n');
  expect(users).toContain('https://github.com/thekevinscott/twilightfactory/actions/runs/9');
  expect(users).toContain('#41');
  expect(users).toContain('fix-main');
}, 60_000);

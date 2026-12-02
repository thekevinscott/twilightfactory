import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';

// The chat's fake model (llm.fixture) calls tf_dispatch on #91, then stops.
// The issue agent's fake model (agent-llm.fixture) runs `sleep 5`, then stops; #91's fix PR #95 has merged.
const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/chat-context/dispatch/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const isIssueAgent = ({ url }: { url: string }) => url.startsWith('https://agent-llm.fixture/');
const task = ({ body }: { body: string }) => {
  const first = (JSON.parse(body).messages as { role: string; content: string | { text?: string }[] }[]).find(({ role }) => role === 'user');
  return typeof first?.content === 'string' ? first.content : (first?.content ?? []).map(part => part.text ?? '').join('');
};

test('The chat dispatches an agent on an issue with tf_dispatch, the same as the a key', async ({ terminal }) => {
  const requests = await proxyRequests();
  const { term } = await startTf(terminal, {
    fixture: 'chat-context/dispatch',
    log: requests.log,
    env: { GH_TOKEN: 'gho_chat_dispatch', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#91\s+·/)).toBeVisible({ timeout: 15_000 });
  // Typed text and Enter apart, so the editor has the line before submitting it.
  term.write('/model fake/fake');
  await expectTerminal(term.getByText('/model fake/fake')).toBeVisible();
  // The first Enter can go to the command's autocomplete; Enter in an empty editor does nothing.
  await vi.waitFor(async () => {
    term.write('\r');
    await expectTerminal(term.getByText('Model: fake')).toBeVisible({ timeout: 1000 });
  }, { timeout: 10_000 });
  term.write('start an agent on 91');
  await expectTerminal(term.getByText('start an agent on 91')).toBeVisible();
  term.write('\r');
  const first = await requests.next(isIssueAgent);
  expect(task(first)).toContain('https://github.com/thekevinscott/twilightfactory/issues/91');
  await expectTerminal(term.getByText(/#91\s+🔨/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('Dispatched it.')).toBeVisible({ timeout: 15_000 });
}, 60_000);

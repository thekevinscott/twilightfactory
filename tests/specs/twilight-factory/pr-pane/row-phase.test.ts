import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/red-fixer/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const withFixer = async (terminal, fixture: string, token: string) =>
  (await startTf(terminal, {
    fixture: `red-fixer/${fixture}`,
    env: { GH_TOKEN: token, PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
    cols: 120,
    rows: 40,
  })).term;

const asksTheModel = ({ url }: { url: string }) => url.includes('/chat/completions');

// Once the fixer asks the model, the session switches to a fixture that lists #40, as if the fixer filed it.
// The fake model's first turn runs `sleep 5`, so the fixer is still at work on #40.
// The 🔨 icon already says an agent is at work, so the row adds no `fixing` text (#454).
test('An issue row with an agent at work shows the working icon and no fixing text', async ({ terminal }) => {
  const requests = await proxyRequests();
  const { term } = await startTf(terminal, {
    fixture: 'red-fixer/working',
    log: requests.log,
    env: { GH_TOKEN: 'gho_row_fixing', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
    cols: 120,
    rows: 40,
  });
  await requests.next(asksTheModel);
  proxyEnv('red-fixer/working-filed', requests.log);
  await expectTerminal(term.getByText(/#40\s+🔨\s+main is red at aaa/)).toBeVisible({ timeout: 15_000 });
  // Read the screen now: the fixer is still at work, so 🔨 is up and a `fixing` suffix would be too.
  expect(term.getByText(/main is red at aaa\s+fixing/).cells).toHaveLength(0);
  await expectTerminal(term.getByText(/#39\s+·\s+Nobody is working on this\s+\S/)).notToBeVisible();
}, 45_000);

// The fixer stops after one turn; its PR #41 is open and the tests run at its head is still going.
test('An issue row shows waiting once its agent has stopped and the PR waits on its tests', async ({ terminal }) => {
  const term = await withFixer(terminal, 'fix-testing', 'gho_row_waiting');
  await expectTerminal(term.getByText(/#40\s+🔀\s+main is red at aaa\s+waiting/)).toBeVisible({ timeout: 30_000 });
}, 45_000);

// Every resume leaves the fix run red; after the third, tf asks Kevin on the issue.
test('An issue row shows question once tf has asked Kevin about its agent', async ({ terminal }) => {
  const term = await withFixer(terminal, 'fix-run-red', 'gho_row_question');
  await expectTerminal(term.getByText(/#40\s+🙋\s+main is red at aaa\s+question/)).toBeVisible({ timeout: 60_000 });
}, 90_000);

import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';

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

// The fake model's first turn runs `sleep 5`, so the fixer is still at work when #40 shows. red-fixer/working lists
// no issue; once the fixer asks the model, the session switches to red-fixer/working-filed, which lists #40.
test('The agent cell says fixing while the fixer works, and the status says fixing and names the issue', async ({ terminal }) => {
  const requests = await proxyRequests();
  const { term } = await startTf(terminal, {
    fixture: 'red-fixer/working',
    log: requests.log,
    env: { GH_TOKEN: 'gho_phase_fixing', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
    cols: 120,
    rows: 40,
  });
  await requests.next(asksTheModel);
  proxyEnv('red-fixer/working-filed', requests.log);
  await expectTerminal(term.getByText(/#40\s+🟡/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/(?<!red )fixer · fixing/)).toBeVisible();
  await expectTerminal(term.getByText(/🟠\s+fixing #40/)).toBeVisible();
  await expectTerminal(term.getByText(/red fixer|red · #40/)).notToBeVisible();
}, 45_000);

// The fixer stops after one turn; its PR #41 is open and the tests run at its head is still going.
test('The agent cell says waiting once the fixer has stopped and its PR waits on its tests', async ({ terminal }) =>
  expectTerminal((await withFixer(terminal, 'fix-testing', 'gho_phase_waiting')).getByText(/(?<!red )fixer · waiting/)).toBeVisible({ timeout: 30_000 }), 45_000);

// Every resume leaves the fix run red; after the third, tf asks Kevin on the issue.
test('The agent cell says question once tf has asked Kevin about the fix', async ({ terminal }) =>
  expectTerminal((await withFixer(terminal, 'fix-run-red', 'gho_phase_question')).getByText(/(?<!red )fixer · question/)).toBeVisible({ timeout: 60_000 }), 90_000);

// The fixer gave up, so nothing works on the issue until Kevin answers; tf says so in bold.
test('The status says stuck, loudly, and waits on Kevin once tf has asked him about the fix', async ({ terminal }) => {
  const term = await withFixer(terminal, 'fix-run-red', 'gho_phase_question');
  await expectTerminal(term.getByText(/🔴\s+stuck · fixer gave up on #40 · waiting on Kevin/)).toBeVisible({ timeout: 60_000 });
  const [cell] = term.getByText('stuck').cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's style
  expect(cell && term._getCharAt(cell.row, cell.col).bold).toBe(true);
  expect(term.getViewableBuffer()[0].join('')).not.toMatch(/\bred\b|🟢/);
}, 90_000);

test('The status keeps saying fixing while the fixer has stopped and its PR waits on its tests', async ({ terminal }) =>
  expectTerminal((await withFixer(terminal, 'fix-testing', 'gho_phase_waiting')).getByText(/🟠\s+fixing #40/)).toBeVisible({ timeout: 30_000 }), 45_000);

// The first read of main's head matches the red run, so the fixer starts; after that, head has moved: the fix landed.
test('The agent cell says completed once the fix has landed and main is not yet retested', async ({ terminal }) =>
  expectTerminal((await withFixer(terminal, 'fix-landed', 'gho_phase_completed')).getByText(/(?<!red )fixer · completed/)).toBeVisible({ timeout: 30_000 }), 45_000);

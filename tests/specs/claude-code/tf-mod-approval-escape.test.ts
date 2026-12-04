import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { vi } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

// The pr-pane/approval fixture (#519): issue #55 has a draft, #61, waiting on Kevin's approval.
test('Escape while confirming an approve cancels only the confirmation, as in tf', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('pr-pane/approval', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#55 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await vi.waitFor(() => {
    if (!holdsFocus(term, '#55 A red run')()) { throw new Error('#55 does not hold the focus'); }
  });
  term.write('\r');
  // The approval lives on the PR tab (#967).
  await expectTerminal(term.getByText(/PR #6[12]\b/)).toBeVisible({ timeout: 15_000 });
  term.write('2');
  await expectTerminal(term.getByText(/Needs you: approve or reject PR #61\b/)).toBeVisible({ timeout: 15_000 });
  term.write('y');
  await expectTerminal(term.getByText(/Approve PR #61\?/)).toBeVisible();
  term.write('\x1b');
  await expectTerminal(term.getByText(/Approve PR #61\?/)).notToBeVisible();
  await expectTerminal(term.getByText(/Needs you: approve or reject PR #61\b/)).toBeVisible();
  await expectTerminal(term.getByText('Before: main red, no red issue, file a red issue.')).toBeVisible();
});

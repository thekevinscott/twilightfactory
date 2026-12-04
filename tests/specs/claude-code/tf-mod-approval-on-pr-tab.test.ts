import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

// The pr-pane/approval fixture (#519): issue #55 has a draft, #61, waiting on Kevin's approval.
test("Kevin approves a draft from the pull request's tab, not the issue's (#967)", async ({ terminal }) => {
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
  await expectTerminal(term.getByText('File a flake instead of a red issue when the same code passed elsewhere.')).toBeVisible({ timeout: 15_000 });
  expect(term.getByText(/Needs you: approve or reject/).cells).toEqual([]);

  term.write('2');
  await expectTerminal(term.getByText(/Needs you: approve or reject PR #61\b/)).toBeVisible({ timeout: 15_000 });
  term.write('y');
  await expectTerminal(term.getByText(/Approve PR #61\?/)).toBeVisible();
});

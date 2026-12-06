import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const TITLE = 'State machine: a red run whose code passed elsewhere';
const URL61 = 'https://github.com/thekevinscott/twilightfactory/pull/61';

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

// The pr-pane/approval fixture (#519): issue #55 has a draft, #61 (one file, +8 −2), waiting on Kevin's approval.
const openPrTab = async (terminal: Parameters<typeof startClaude>[0], cols: number) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('pr-pane/approval', log), GH_TOKEN: 'gho_mod' }, cols, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  // Under 100 columns Claude Code doesn't seat the pane unasked.
  if (cols < 100) { term.submit('/twilightfactory'); }
  await expectTerminal(term.getByText(/#55 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await vi.waitFor(() => {
    if (!holdsFocus(term, '#55 A red run')()) { throw new Error('#55 does not hold the focus'); }
  });
  term.write('\r');
  await expectTerminal(term.getByText(/PR #6[12]\b/)).toBeVisible({ timeout: 15_000 });
  term.write('2');
  await expectTerminal(term.getByText(URL61)).toBeVisible({ timeout: 15_000 });
  return { term, log };
};

// Kevin never approves a draft from the pane (#1100): its header is the title line and the URL, nothing else.
test("The draft's PR tab opens on its title line and URL, with no approve (#1100)", async ({ terminal }) => {
  const { term, log } = await openPrTab(terminal, 160);
  await expectTerminal(term.getByText(TITLE)).toBeVisible();
  expect(term.getByText(/Needs you/).cells).toEqual([]);
  expect(term.getByText(/Approve/).cells).toEqual([]);
  expect(term.getByText(/PR #61\b/).cells.length).toBeLessThanOrEqual('PR #61'.length);
  term.write('y');
  term.write('y');
  await expectTerminal(term.getByText(/Approve PR #61\?/)).notToBeVisible();
  expect(requestLog(log).filter(({ method, body }) => method === 'POST' && body.includes('ReadyForReview'))).toEqual([]);
});

// The size stays on the title's row when the title is too long for the pane (#1098).
test("The draft's size stays on its title line in a narrow pane (#1100)", async ({ terminal }) => {
  const { term } = await openPrTab(terminal, 80);
  await expectTerminal(term.getByText('1 file · +8 −2')).toBeVisible();
  const [title] = term.getByText(/State machine:/).cells;
  const sizeRows = new Set(term.getByText('1 file · +8 −2').cells.map(({ row }) => row));
  expect([...sizeRows]).toEqual([title?.row]);
});

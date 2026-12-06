import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const BAR = 'd discuss';

// The focus ring draws its row in reverse video. Read cell by cell, as getByText's columns run one right after an emoji (#1011).
const ringedText = (term: ReturnType<typeof startClaude>, row: number) =>
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  Array.from({ length: 160 }, (_, col) => term._getCharAt(row, col))
    .filter(cell => cell.reverse)
    .map(cell => cell.data)
    .join('')
    .trim();
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => Array.from({ length: 40 }, (_, row) => ringedText(term, row)).includes(text);

// tf asked Kevin on red issue #93 when its fixer gave up (#1167).
test('d on a row where tf asked Kevin sends the session a prompt to explain the question, with links', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('tf-mod/fixer-asked', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#93 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#93 Main fails at aaa')).toBe(true);
  await expectTerminal(term.getByText(BAR)).toBeVisible();
  term.write('d');
  const discussed = () =>
    requestLog(log).some(({ url, body }) => url.includes('/v1/messages') && body.includes('#93') && body.includes('https://github.com/thekevinscott/twilightfactory/issues/93'));
  await expect.poll(discussed, { timeout: 15_000 }).toBe(true);
}, 60_000);

// #91 has an open pull request and no question on it.
test('It leaves d off the bar for a row where nobody is asking a question', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/issue-view-open-pr', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  await expectTerminal(term.getByText('x close')).toBeVisible();
  expect(term.getByText(BAR).cells).toEqual([]);
}, 60_000);

/** The d key asks the session to explain a question tf put to Kevin (#1167). */
import { execFileSync } from 'node:child_process';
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

/**
 * tf asked Kevin on #90, whose agent's worktree is there with no agent in it. The prompt carries links so the session
 * can explain the question in place (#1167). A failing issue's fixer never asks (#1481).
 */
test.skip('d on a row where tf asked Kevin sends the session a prompt to explain the question, with links', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'issue-90', '.worktrees/issue-90'], { cwd, stdio: 'ignore' });
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('tf-mod/needs-kevin', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd });
  await expectTerminal(term.getByText(/#90 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  // Down until the ring reaches #90, wherever the pane sorts it. One Down at a time: on a loaded runner a second Down
  // sent before the first moved the ring went past #90, off the list's last row and onto the prompt (#3305).
  const ringedRows = () => Array.from({ length: 40 }, (_, row) => ringedText(term, row)).join('\n');
  let pressedAt: string | undefined;
  const reaches90 = () => {
    if (holdsFocus(term, '#90 Open since last week')()) {
      return true;
    }
    const ringed = ringedRows();
    if (ringed.trim() !== '' && ringed !== pressedAt) {
      pressedAt = ringed;
      term.write('\x1b[B');
    }
    return false;
  };
  // Each step waits on a redraw, so the walk gets the same budget as the pane's first draw, not poll's default second (#3602).
  await expect.poll(reaches90, { interval: 300, timeout: 15_000 }).toBe(true);
  await expectTerminal(term.getByText(BAR)).toBeVisible();
  term.write('d');
  const discussed = () =>
    requestLog(log).some(
      ({ url, body }) => url.includes('/v1/messages') && body.includes('#90') && body.includes('https://github.com/thekevinscott/twilightfactory/issues/90'),
    );
  await expect.poll(discussed, { timeout: 15_000 }).toBe(true);
}, 60_000);

/** #91 has an open pull request and no question on it, so d has nothing to discuss there (#1167). */
test.skip('It leaves d off the bar for a row where nobody is asking a question', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/issue-view-open-pr', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review'), { timeout: 15_000 }).toBe(true);
  await expectTerminal(term.getByText('x close')).toBeVisible();
  expect(term.getByText(BAR).cells).toEqual([]);
}, 60_000);

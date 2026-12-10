/**
 * The issue list scrolls to keep the selected row in view, so every issue stays reachable when the list is taller than
 * the pane (#1647). Each scroll waits for the screen to settle before the next key, so a key never lands mid-draw (#2472).
 */
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

type Term = ReturnType<typeof startClaude>;

// The terminal has 40 rows, so 60 issues are taller than any pane Claude Code gives the list.
const COUNT = 60;
const repoUrl = 'https://github.com/thekevinscott/twilightfactory';
const stamp = (index: number) => new Date(Date.UTC(2026, 10, 1) + index * 60_000).toISOString().replace('.000', '');

const issue = (number: number) => ({
  number,
  node_id: `I_node${number}`,
  title: `Issue number ${number}`,
  body: `Body of issue ${number}`,
  html_url: `${repoUrl}/issues/${number}`,
  state: 'open',
  user: { login: 'thekevinbot' },
  labels: [],
  comments: 0,
  created_at: stamp(number),
  updated_at: stamp(number),
  closed_at: null,
});

// The claude-code/issue-table fixture with its issues swapped for 60 plain ones.
const tallFixture = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-pane-scroll-'));
  cpSync(fileURLToPath(new URL('../../fixtures/claude-code/issue-table', import.meta.url)), dir, { recursive: true });
  const repo = path.join(dir, 'api.github.com/repos/thekevinscott/twilightfactory');
  const numbers = Array.from({ length: COUNT }, (_, index) => index + 1);
  writeFileSync(path.join(repo, 'issues.json'), JSON.stringify(numbers.map(issue).reverse()));
  writeFileSync(path.join(repo, 'issues/1.json'), JSON.stringify(issue(1)));
  mkdirSync(path.join(repo, 'issues/1'), { recursive: true });
  writeFileSync(path.join(repo, 'issues/1/comments.json'), '[]');
  return dir;
};

const label = (number: number) => `#${number} Issue number ${number}`;

// The focus ring draws its row in reverse video, so a ringed row is also a drawn one.
const holdsFocus = (term: Term, text: string) => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

const ringOn = (term: Term, text: string) =>
  vi.waitFor(() => {
    if (!holdsFocus(term, text)) {
      throw new Error(`${text} does not hold the ring`);
    }
  });

// The screen's text and reverse video, the ring included.
const frame = (term: Term) => {
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to map the viewport to buffer rows.
  const top = term._scrollbackLen();
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  const cell = (row: number, col: number, text: string) => (term._getCharAt(top + row, col).reverse ? `\x1b${text}` : text);
  const rows = term.getViewableBuffer().map((cells, row) => cells.map((text, col) => cell(row, col, text)).join(''));
  return rows.join('\n');
};

// Claude Code gives the pane's key hook 50 ms. A key sent while it still draws a scroll's frames can miss that on a
// loaded runner and go to the prompt (#2472), so the key after a scroll waits for the screen to hold still for longer.
const QUIET_MS = 100;
const settled = (term: Term) => {
  let last = frame(term);
  let since = Date.now();
  return vi.waitFor(
    () => {
      const now = frame(term);
      if (now !== last) {
        last = now;
        since = Date.now();
      }
      if (Date.now() - since < QUIET_MS) {
        throw new Error('the screen is still drawing');
      }
    },
    { timeout: 5000, interval: 20 },
  );
};

// Newest first: #60 at the top, #1 at the bottom. ctrl+x tab gives the pane the keys on the top row.
const ringOnTop = async (terminal: Parameters<typeof startClaude>[0]) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv(tallFixture(), log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(label(COUNT))).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await ringOn(term, label(COUNT));
  await settled(term);
  return term;
};

const walk = async (term: Term, key: string, from: number, to: number) => {
  const step = from < to ? 1 : -1;
  for (let number = from + step; number !== to + step; number += step) {
    const scrolls = term.getByText(label(number)).cells.length === 0;
    term.write(key);
    await expectTerminal(term.getByText(label(number))).toBeVisible();
    await ringOn(term, label(number));
    if (scrolls) {
      await settled(term);
    }
  }
};

/** 60 issues in a 40-row terminal. Walking down to #1 scrolls #60 out of view, and walking back up scrolls #1 out. */
test('Moving down past the last row the pane shows scrolls the list to the selected issue, and back up to the first', async ({ terminal }) => {
  const term = await ringOnTop(terminal);
  await walk(term, 'j', COUNT, 1);
  expect(term.getByText(label(COUNT)).cells).toEqual([]);
  await walk(term, 'k', 1, COUNT);
  expect(term.getByText(label(1)).cells).toEqual([]);
});

/** Reaching the bottom row is not enough: Enter on it must open that issue's view. */
test('The last issue of a list taller than the pane can be reached and opened', async ({ terminal }) => {
  const term = await ringOnTop(terminal);
  await walk(term, 'j', COUNT, 1);
  term.write('\r');
  await expectTerminal(term.getByText('Body of issue 1')).toBeVisible({ timeout: 15_000 });
});

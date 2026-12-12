/**
 * The issue list scrolls to keep the selected row in view, so every issue stays reachable when the list is taller than
 * the pane (#1647).
 */
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { expect, test, vi } from 'vitest';
import { claudeSession, claudeVersion, startClaude } from '../../claude-code.ts';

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

// Newest first: #60 at the top, #1 at the bottom. ctrl+x tab gives the pane the keys on the top row. Each test starts
// there and leaves the ring back on it. The ring is drawn before the pane grows a row for the command bar and draws
// again. A key sent between the two is lost on a loaded runner, so the keys wait for the bar, the last effect of
// ctrl+x tab (#985, #2915).
const session = claudeSession(async terminal => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv(tallFixture(), log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(label(COUNT))).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await ringOn(term, label(COUNT));
  await expectTerminal(term.getByText('x close')).toBeVisible();
  return term;
});

// g rings the first row from anywhere in the list, which scrolls it back to the top.
const backToTop = async (term: Term) => {
  term.write('g');
  await ringOn(term, label(COUNT));
};

// Moves the ring one row at a time with `key` from issue `from`, until issue `gone` has scrolled out of view. Stopping
// there, not at the list's end, keeps the keys to about one pane's height: each is one more chance for a busy runner to
// miss Claude Code's 50 ms key deadline (#2712). The issue the ring ends on.
const walkUntilGone = async (term: Term, key: string, from: number, gone: number) => {
  const step = key === 'j' ? -1 : 1;
  let number = from;
  while (term.getByText(label(gone)).cells.length > 0 && number + step >= 1 && number + step <= COUNT) {
    number += step;
    term.write(key);
    await ringOn(term, label(number));
  }
  return number;
};

/**
 * 60 issues in a 40-row terminal. Moving down from #60 past the pane's last row scrolls the list one row, so #60 goes out
 * of view and #59 stays. The walk stops there, so it sends about a pane's height of keys (#2712).
 */
test.skip('Moving down past the last row the pane shows scrolls the list one row to the selected issue', async () => {
  const term = session();
  const ringed = await walkUntilGone(term, 'j', COUNT, COUNT);
  expect(ringed).toBeGreaterThan(1);
  await expectTerminal(term.getByText(label(COUNT - 1))).toBeVisible();
  await backToTop(term);
});

/**
 * G scrolls the list to #1 at the bottom. Moving up from there past the pane's first row scrolls back one row, so #1 goes
 * out of view and #2 stays (#2712).
 */
test.skip('Moving up past the first row the pane shows scrolls the list one row back to the selected issue', async () => {
  const term = session();
  term.write('G');
  await ringOn(term, label(1));
  expect(term.getByText(label(COUNT)).cells).toEqual([]);
  const ringed = await walkUntilGone(term, 'k', 1, 1);
  expect(ringed).toBeLessThan(COUNT);
  await expectTerminal(term.getByText(label(2))).toBeVisible();
  await backToTop(term);
});

/** Reaching the bottom row is not enough: Enter on it must open that issue's view. G gets there in one key (#2712). */
test.skip('The last issue of a list taller than the pane can be reached and opened', async () => {
  const term = session();
  term.write('G');
  await ringOn(term, label(1));
  term.write('\r');
  await expectTerminal(term.getByText('Body of issue 1')).toBeVisible({ timeout: 15_000 });
  term.write('\x1b');
  await expectTerminal(term.getByText('Body of issue 1')).notToBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#\d+ Issue number/)).toBeVisible({ timeout: 15_000 });
  await backToTop(term);
});

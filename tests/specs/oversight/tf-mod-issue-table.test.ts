/**
 * The issue list as a table: an issue column, a PR column and a header row, with the ring moving between cells (#980).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, onTestFinished, vi } from 'vitest';
import { claudeSession, claudeVersion, clockTicks, startClaude } from '../../claude-code.ts';

const COLS = 160;

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

type Term = ReturnType<typeof startClaude>;

const line = (term: Term, row: number) =>
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  Array.from({ length: COLS }, (_, col) => term._getCharAt(row, col));

// Each row's text in reverse video, which the focus ring draws, keyed by row.
const ringed = (term: Term) => () =>
  Array.from({ length: 40 }, (_, row) => ({
    row,
    text: line(term, row)
      .filter(cell => cell.reverse)
      .map(cell => cell.data)
      .join('')
      .trim(),
  })).filter(({ text }) => text !== '');

const rowOf = (term: Term, text: string) => term.getByText(text).cells[0]?.row;
const colOf = (term: Term, text: string) => term.getByText(text).cells[0]?.col;

// Whether the ring holds `text`, on `row` if given.
const ringOn = (term: Term, text: string | RegExp, row?: number) => () =>
  ringed(term)().some(cell => (typeof text === 'string' ? cell.text === text : text.test(cell.text)) && (row === undefined || cell.row === row));

const giveKeys = async (term: Term, first: RegExp) => {
  term.write('\x18');
  term.write('\t');
  await vi.waitFor(() => {
    if (!ringOn(term, first)()) {
      throw new Error(`the ring is not on ${first}`);
    }
  });
};

const FIRST = /#91 Open and in review/;

// A tick of the mod's clock every 300 ms, logged as a start of tf's loop.
const clock = () => {
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  return { systemd, env: { TF_SYSTEMD_LOG: systemd, TF_REFRESH_MS: '300' } };
};

// The ring staying put draws nothing new to wait on, so wait for three more ticks of the mod's clock past the last key.
const ticked = async (systemd: string) => {
  const seen = clockTicks(systemd);
  await vi.waitFor(
    () => {
      if (clockTicks(systemd) <= seen + 2) {
        throw new Error('the mod has not ticked yet');
      }
    },
    { timeout: 15_000 },
  );
};

// The claude-code/issue-table fixture: #91 with pull request #95, #90 with none, #89 with pull request #96.
const startTable = async (terminal: Parameters<typeof startClaude>[0]) => {
  const { log } = await proxyRequests();
  const { systemd, env } = clock();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/issue-table', log), GH_TOKEN: 'gho_mod', ...env }, cols: COLS, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('#89 Open with a pull request')).toBeVisible({ timeout: 15_000 });
  await giveKeys(term, FIRST);
  return { term, systemd };
};

const table = claudeSession(startTable);

// Back to the list with the ring on #91's issue cell, where startTable left it, so each test starts there.
const restore = async (term: Term) => {
  if (term.getByText('Esc back').cells.length > 0) {
    term.write('\x1b');
    await expectTerminal(term.getByText('Esc back')).notToBeVisible({ timeout: 5000 });
  }
  const prompt = rowOf(term, '❯');
  if (ringed(term)().every(({ row }) => row === prompt)) {
    await giveKeys(term, FIRST);
  }
  if (!ringOn(term, FIRST)()) {
    term.write('g');
  }
  await vi.waitFor(
    () => {
      if (!ringOn(term, FIRST)()) {
        throw new Error(`the ring is not on ${FIRST}`);
      }
    },
    { timeout: 5000 },
  );
};

const shared = () => {
  const { term } = table();
  onTestFinished(() => restore(term));
  return term;
};

// The pr-pane/epics fixture: epic #120 with sub-issues #121, #122 and #123, then plain issue #90.
const startEpics = async (terminal: Parameters<typeof startClaude>[0]) => {
  const { log } = await proxyRequests();
  const { systemd, env } = clock();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('pr-pane/epics', log), GH_TOKEN: 'gho_epics', ...env }, cols: COLS, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('#120 Nest the pane (1/3)')).toBeVisible({ timeout: 15_000 });
  await giveKeys(term, /#120 Nest the pane/);
  return { term, systemd };
};

/** The PR column lines up at the right edge, so an issue with a pull request reads apart from one without (#980). */
test.skip('A row with an open pull request ends in its number at the right, and one without has none', async () => {
  const term = shared();
  // The pane's border closes each row.
  const marks = (row: number | undefined) =>
    line(term, row ?? -1)
      .map(cell => cell.data)
      .join('')
      .replace(/│\s*$/, '')
      .trimEnd();
  expect(marks(rowOf(term, '#91 Open and in review'))).toMatch(/#91 Open and in review.* {10,}#95$/);
  expect(marks(rowOf(term, '#89 Open with a pull request'))).toMatch(/ {10,}#96$/);
  expect(marks(rowOf(term, '#90 Open since last week'))).not.toMatch(/#9[56]/);
}, 60_000);

/** Each row has two targets, so Enter can open the issue or go straight to its PR tab (#980). */
test.skip("Left and right move the ring between a row's issue and pull request cells, and Enter on the PR cell opens the PR tab", async () => {
  const term = shared();
  const row = rowOf(term, '#91 Open and in review');
  term.write('\x1b[C');
  await expect.poll(ringOn(term, '#95', row)).toBe(true);
  term.write('\x1b[D');
  await expect.poll(ringOn(term, /#91 Open and in review/, row)).toBe(true);
  term.write('\x1b[C');
  await expect.poll(ringOn(term, '#95', row)).toBe(true);
  term.write('\r');
  await expectTerminal(term.getByText('https://github.com/thekevinscott/twilightfactory/pull/95')).toBeVisible({ timeout: 15_000 });
  expect(term.getByText('Last line of the body').cells).toEqual([]);
}, 60_000);

/** From a PR cell, Up and Down jump to the next row that has a PR, so the ring never lands on an empty cell (#980). */
test.skip('Up and down keep the column, and from a PR cell skip rows without one', async () => {
  const term = shared();
  const [first, plain, last] = [rowOf(term, '#91 Open and in review'), rowOf(term, '#90 Open since last week'), rowOf(term, '#89 Open with a pull request')];
  term.write('\x1b[C');
  await expect.poll(ringOn(term, '#95', first)).toBe(true);
  term.write('\x1b[B');
  await expect.poll(ringOn(term, '#96', last)).toBe(true);
  term.write('\x1b[A');
  await expect.poll(ringOn(term, '#95', first)).toBe(true);
  term.write('\x1b[D');
  await expect.poll(ringOn(term, /#91 Open and in review/, first)).toBe(true);
  term.write('\x1b[B');
  await expect.poll(ringOn(term, /#90 Open since last week/, plain)).toBe(true);
}, 60_000);

/** The status row has no PR cell, so the ring must not get stuck in the PR column above the list (#980). */
test.skip('Up past the top row rests on the status row, never on a PR cell', async () => {
  const term = shared();
  const { systemd } = table();
  const first = rowOf(term, '#91 Open and in review') ?? 0;
  const onStatusRow = () => ringed(term)().every(cell => cell.row < first && cell.text !== '✓') && ringed(term)().length > 0;
  term.write('\x1b[A');
  await expect.poll(onStatusRow).toBe(true);
  for (let i = 0; i < 3; i += 1) {
    term.write('\x1b[A');
  }
  await ticked(systemd);
  expect(ringed(term)()).toHaveLength(1);
  expect(onStatusRow()).toBe(true);
}, 60_000);

/** The disclosure cell shows state only; e does the expanding, so the ring skips it (#980). */
test.skip("An epic's row leads with its disclosure cell, which the ring never lands on, and e opens and closes the epic", async ({ terminal }) => {
  const { term, systemd } = await startEpics(terminal);
  expect(colOf(term, '▸')).toBeLessThan(colOf(term, '#120 Nest the pane') ?? 0);
  term.write('\x1b[D');
  await ticked(systemd);
  expect(ringOn(term, /#120 Nest the pane/)()).toBe(true);
  expect(ringOn(term, '▸')()).toBe(false);
  term.write('e');
  await expectTerminal(term.getByText('#121 First child task')).toBeVisible();
  await expectTerminal(term.getByText('▾')).toBeVisible();
  await expect.poll(ringOn(term, /#120 Nest the pane/)).toBe(true);
  term.write('e');
  await expectTerminal(term.getByText('#121 First child task')).notToBeVisible();
  await expectTerminal(term.getByText('▸')).toBeVisible();
}, 60_000);

/**
 * The header labels the columns without being a stop for the ring, so the arrows still go from the first row to the
 * status row (#980).
 */
test.skip('A header row above the issue rows names the issue and PR columns, aligned to their cells, and the arrows skip it', async () => {
  const term = shared();
  const first = rowOf(term, '#91 Open and in review') ?? 0;
  const header = line(term, first - 1)
    .map(cell => cell.data)
    .join('');
  const prEnd =
    line(term, first)
      .map(cell => cell.data)
      .lastIndexOf('#') +
    '#95'.length -
    1;
  // #90's row, as curtaincall's getByText counts 🏷️'s variation selector on #91's as a column of its own (#1011).
  expect(header.indexOf('Issue')).toBe(colOf(term, '#90 Open since last week'));
  expect(header.lastIndexOf('PR') + 'PR'.length - 1).toBe(prEnd);
  term.write('\x1b[C');
  await expect.poll(ringOn(term, '#95', first)).toBe(true);
  term.write('\x1b[A');
  await expect.poll(() => ringed(term)().some(({ row }) => row === first - 3)).toBe(true);
  expect(ringed(term)().some(({ row }) => row === first - 1)).toBe(false);
}, 60_000);

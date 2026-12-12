/** How epics and their sub-issues show and move in the pane's issue list (#570). */
import { execFile } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, onTestFinished, vi } from 'vitest';
import { claudeSession, claudeVersion, loopJournal, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

type Term = ReturnType<typeof startClaude>;

// The pr-pane/epics fixture: epic #120 with sub-issues #121 and #122 (open) and #123 (closed), then plain issue #90.
const start = async (terminal: Parameters<typeof startClaude>[0]) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/epics', log), GH_TOKEN: 'gho_epics' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/▸ .*#120 Nest the pane \(1\/3\)/)).toBeVisible({ timeout: 15_000 });
  return term;
};

// The focus ring draws its row in reverse video.
const holdsFocus = (term: Term, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

// The rows drawn in reverse video, and the screen, so a ring off its row says where it went (#1897).
const ringReport = (term: Term) => {
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read the screen.
  const lines = term._getScreenText().split('\n');
  const ringed = lines.flatMap((line, row) => {
    const text = [...line]
      // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
      .map((char, col) => (term._getCharAt(row, col).reverse ? char : ' '))
      .join('')
      .trim();
    return text ? [`${row}: ${text}`] : [];
  });
  return `reversed:\n${ringed.join('\n')}\nscreen:\n${lines.join('\n')}`;
};

// The ring holds `text`'s row by curtaincall's default poll, or the failure prints where it is.
const ringStaysOn = (term: Term, text: string) =>
  vi.waitFor(() => {
    if (!holdsFocus(term, text)()) {
      throw new Error(`${text} does not hold the ring\n${ringReport(term)}`);
    }
  });

const session = claudeSession(start);

// The epic collapsed and the keys back at the prompt, as start left them, so each test starts there.
const restore = async (term: Term) => {
  if (['#120 Nest the pane', 'show 1 closed', '#121 First child task', '#122 Second child task', '#90 A plain issue'].every(row => !holdsFocus(term, row)())) {
    return;
  }
  if (!holdsFocus(term, '#120 Nest the pane')()) {
    term.write('g');
    await ringStaysOn(term, '#120 Nest the pane');
  }
  if (term.getByText('#121 First child task').cells.length > 0) {
    term.write('e');
    await expectTerminal(term.getByText('#121 First child task')).notToBeVisible({ timeout: 5000 });
  }
  term.write('\x1b');
  await vi.waitFor(
    () => {
      if (holdsFocus(term, '#120 Nest the pane')()) {
        throw new Error('the pane still holds the keys');
      }
    },
    { timeout: 5000 },
  );
};

// ctrl+x tab gives the pane the keys, on its first row: the epic.
const onEpic = async () => {
  const term = session();
  onTestFinished(() => restore(term));
  term.write('\x18');
  term.write('\t');
  await vi.waitFor(() => {
    if (!holdsFocus(term, '#120 Nest the pane')()) {
      throw new Error('#120 does not hold the ring');
    }
  });
  return term;
};

// e on the epic's row expands it, and the ring stays on the epic (#1030).
const expanded = async () => {
  const term = await onEpic();
  term.write('e');
  await expectTerminal(term.getByText('#121 First child task')).toBeVisible();
  return term;
};

/** A collapsed epic keeps a long list short; its sub-issues show only when asked for (#570). */
test.skip('An epic in the pane starts collapsed, with its sub-issues hidden', async () => {
  const term = session();
  await expectTerminal(term.getByText('#90 A plain issue')).toBeVisible();
  await expectTerminal(term.getByText('#121')).notToBeVisible();
  await expectTerminal(term.getByText('#123')).notToBeVisible();
});

/**
 * Sub-issues sit indented right under their epic, so the nesting reads at a glance. Closed ones stay hidden under the
 * toggle row (#1834).
 */
test.skip("e on an epic's row expands it to show its sub-issues indented under it", async () => {
  const term = await expanded();
  await expectTerminal(term.getByText(/▾ .*#120 Nest the pane/)).toBeVisible();
  await expectTerminal(term.getByText('#122 Second child task')).toBeVisible();
  // Closed sub-issues stay hidden under the row that toggles them (#1834).
  await expectTerminal(term.getByText('#123')).notToBeVisible();
  await expectTerminal(term.getByText('#90 A plain issue')).toBeVisible();
  const [epic] = term.getByText('#120').cells;
  const [child] = term.getByText('#121').cells;
  expect(child?.col).toBeGreaterThan(epic?.col ?? Number.POSITIVE_INFINITY);
  expect(child?.row).toBe((epic?.row ?? -3) + 2);
  await ringStaysOn(term, '#120 Nest the pane');
});

/** Collapsing keeps the ring on the epic, so the next key acts where Kevin is looking (#1030). */
test.skip("e on an expanded epic's row collapses it", async () => {
  const term = await expanded();
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
  term.write('e');
  await expectTerminal(term.getByText('#121')).notToBeVisible();
  await expectTerminal(term.getByText(/▸ .*#120 Nest the pane/)).toBeVisible();
  expect(holdsFocus(term, '#120 Nest the pane')()).toBe(true);
});

/** A sub-issue has no disclosure cell, and left no longer closes its epic (#980). */
test.skip('Left on a sub-issue in the pane keeps the ring on it and the epic open', async () => {
  const term = await expanded();
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
  term.write('\x1b[B');
  term.write('\x1b[B');
  term.write('\x1b[B');
  await expect.poll(holdsFocus(term, '#122 Second child task')).toBe(true);
  term.write('\x1b[D');
  // Up reaches #121 only from #122 with the epic open, so it shows Left moved nothing.
  term.write('\x1b[A');
  await expect.poll(holdsFocus(term, '#121 First child task')).toBe(true);
  await expectTerminal(term.getByText('#122 Second child task')).toBeVisible();
});

/**
 * A newer issue joins the list above the ring, and the loop's journal says GitHub changed (#749). Claude Code keeps
 * the ring at its index, but it stays on #90 (#718), and the row above it is still the epic (#693). The journal says
 * so only once the loop has read the newer list, as tf's own loop does: the mod's read answers from what the loop
 * holds (#1391, #1667). The ring comes back once the redraw lands, however late (#2026).
 */
test.skip('The ring stays on its row when a newer issue joins the list above it', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const journal = loopJournal();
  const cwd = gitRepo();
  const runtime = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const env = { ...proxyEnv('pr-pane/epics', log), GH_TOKEN: 'gho_epics', TF_JOURNAL: journal.file, XDG_RUNTIME_DIR: runtime };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd, loopWatch: '300' });
  const loopIssues = () =>
    promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env: { ...process.env, XDG_RUNTIME_DIR: runtime }, encoding: 'utf8' }).then(
      ({ stdout }) => (JSON.parse(stdout).issues as { number: number }[]).map(({ number }) => number),
      () => [],
    );
  await expectTerminal(term.getByText(/▸ .*#120 Nest the pane \(1\/3\)/)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
  term.write('\x1b[B');
  await expect.poll(holdsFocus(term, '#90 A plain issue')).toBe(true);
  proxyEnv('pr-pane/epics-newer', log);
  await expect.poll(loopIssues, { timeout: 15_000 }).toContain(130);
  journal.write('changed: issues');
  await expectTerminal(term.getByText('#130 A newer issue')).toBeVisible({ timeout: 15_000 });
  // A ring off its row prints where it went (#2026).
  await ringStaysOn(term, '#90 A plain issue');
  term.write('\x1b[A');
  await ringStaysOn(term, '#120 Nest the pane');
  term.write('e');
  await expectTerminal(term.getByText('#121 First child task')).toBeVisible();
}, 60_000);

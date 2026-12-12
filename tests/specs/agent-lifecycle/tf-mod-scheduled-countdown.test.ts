/**
 * The mod pane's terminal form of tf's countdown clock (#2952, #2944): the robot button's list of scheduled agents shows,
 * after each agent's next run, a circle that empties as that run nears and the time left beside it.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { vi } from 'vitest';
import { startClaude } from '../../claude-code.ts';
import { pressUntil } from '../../press-until.ts';

const COLS = 160;

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));

// The ring covers the emoji's two cells, the second read as a space.
const ROBOT_RING = /^🤖 ?$/;

type Term = ReturnType<typeof startClaude>;

// The focus ring draws its element in reverse video.
const ringHolds = (term: Term, pattern: RegExp) => () =>
  Array.from({ length: 40 }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: COLS }, (__, col) => term._getCharAt(row, col))
      .filter(cell => cell.reverse)
      .map(cell => cell.data)
      .join(''),
  ).some(text => pattern.test(text));

const until = (check: () => boolean) =>
  vi.waitFor(
    () => {
      if (!check()) {
        throw new Error('not yet');
      }
    },
    { timeout: 15_000 },
  );

const DAY_MS = 86_400_000;

// The next fire of `0 22 * * *` after now, in UTC.
const nextFire = () => {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 22, 0));
  if (next.getTime() <= now.getTime()) {
    next.setUTCDate(next.getUTCDate() + 1);
  }
  return next;
};

// The circle for the share of the day left before the next fire, from full to empty, as the clock draws it.
const FACES = ['○', '◔', '◑', '◕', '●'];
const faceFor = (left: number) => FACES[Math.min(FACES.length - 1, Math.round(left * (FACES.length - 1)))] ?? '';

// origin/main holds one agent, nightly daily at 22:00 UTC, that ran at its latest fire.
const withAgent = () => {
  const cwd = gitRepo();
  mkdirSync(path.join(cwd, 'agents', 'nightly'), { recursive: true });
  writeFileSync(path.join(cwd, 'agents', 'nightly', 'agent.json'), JSON.stringify({ name: 'nightly', cron: '0 22 * * *', label: 'nightly' }));
  writeFileSync(path.join(cwd, 'agents', 'nightly', 'system.md'), '# nightly\n\nSpec brief.\n');
  const state = path.join(cwd, '.worktrees', 'agent-nightly', '.state', 'scheduled', 'agent.json');
  mkdirSync(path.dirname(state), { recursive: true });
  writeFileSync(state, `${JSON.stringify({ state: 'complete', tries: 0, due: new Date(nextFire().getTime() - DAY_MS).toISOString() })}\n`);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, stdio: 'ignore' });
  git('add', 'agents');
  git('commit', '-q', '-m', 'agents');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  cpSync(path.join(root, '.claude/hooks'), path.join(cwd, '.claude/hooks'), { recursive: true });
  return cwd;
};

/**
 * The terminal can't draw the review site's ring, so the clock is a circle glyph that empties in quarters, with the time
 * left in hours or minutes. The day between two fires of a daily cron is the whole.
 */
test.skip("The robot list shows a terminal clock to each scheduled agent's next run", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, {
    mod,
    env: { ...proxyEnv('claude-code/issue-row-robot-long', log), GH_TOKEN: 'gho_mod', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
    cols: COLS,
    cwd: withAgent(),
  });
  await expectTerminal(term.getByText(/review +release/)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await until(ringHolds(term, /#91 /));
  term.write('\x1b[A');
  await until(ringHolds(term, /tests running \(plain\)$/));
  await pressUntil(term, '\x1b[C', ringHolds(term, ROBOT_RING), { timeout: 15_000 });
  term.write('\r');
  await expectTerminal(term.getByText('Esc close')).toBeVisible({ timeout: 15_000 });

  const next = nextFire();
  const shown = `${next.toISOString().slice(0, 10)} 22:00 UTC`;
  const face = faceFor((next.getTime() - Date.now()) / DAY_MS);
  await expectTerminal(term.getByText(new RegExp(`nightly +${shown} +${face} \\d+[mh]\\b`))).toBeVisible({ timeout: 15_000 });
}, 60_000);

/**
 * The robot popover's run-now refuses a scheduled agent while Claude Code lists a live subagent for it (#2129). tf's loop
 * can't see the session's subagents, so its run-now route goes only by the state file (#2118); the mod checks first.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { loopJournal, startClaude } from '../../claude-code.ts';

const COLS = 160;

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));

const ROBOT_RING = /^🤖 ?$/;

type Term = ReturnType<typeof startClaude>;

const ringed = (term: Term) => () =>
  Array.from({ length: 40 }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: COLS }, (__, col) => term._getCharAt(row, col))
      .filter(cell => cell.reverse)
      .map(cell => cell.data)
      .join(''),
  );

const ringHolds = (term: Term, pattern: RegExp) => () => ringed(term)().some(text => pattern.test(text));

const until = (check: () => boolean) =>
  vi.waitFor(
    () => {
      if (!check()) {
        throw new Error('not yet');
      }
    },
    { timeout: 15_000 },
  );

const ringText = (term: Term) =>
  ringed(term)()
    .filter(text => text.trim())
    .join('|');

// One key at a time, each waiting for the ring to move: a fixed pause let a slow render take a second key past the
// target on a loaded runner (#2299).
const pressUntil = async (term: Term, key: string, target: RegExp) => {
  for (let step = 0; step < 4 && !ringHolds(term, target)(); step += 1) {
    const before = ringText(term);
    term.write(key);
    await until(() => ![before, ''].includes(ringText(term)));
  }
  await until(ringHolds(term, target));
};

const settle = () =>
  new Promise(resolve => {
    setTimeout(resolve, 300);
  });

// origin/main holds qa, daily at 03:00 UTC, and the session's settings allow no tools, so its subagent does nothing.
const withAgent = () => {
  const cwd = gitRepo();
  mkdirSync(path.join(cwd, 'agents', 'qa'), { recursive: true });
  writeFileSync(path.join(cwd, 'agents', 'qa', 'agent.json'), JSON.stringify({ name: 'qa', cron: '0 3 * * *', label: 'qa' }));
  writeFileSync(path.join(cwd, 'agents', 'qa', 'system.md'), '# qa\n\nSpec brief: read README.md and report what is stale.\n');
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, stdio: 'ignore' });
  git('add', 'agents');
  git('commit', '-q', '-m', 'agents');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  cpSync(path.join(root, '.claude/hooks'), path.join(cwd, '.claude/hooks'), { recursive: true });
  writeFileSync(path.join(cwd, '.claude/settings.json'), JSON.stringify({ permissions: { defaultMode: 'default', allow: [] } }));
  return cwd;
};

// The last fire of `0 3 * * *` at or before now, in UTC.
const lastFire = () => {
  const now = new Date();
  const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 3, 0));
  if (last.getTime() > now.getTime()) {
    last.setUTCDate(last.getUTCDate() - 1);
  }
  return last.toISOString();
};

/**
 * tf starts qa's subagent, and the fixture's model never answers it, so it stays live (#2046). Its state file then says
 * complete, as a stale or hand-edited one can. Run now must keep that file's `due`, so tf's loop queues no second run,
 * and say qa is already running (#2129).
 */
test('Run now on a scheduled agent whose subagent is live says it is already running and leaves its state file alone', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = withAgent();
  const journal = loopJournal();
  const env = { ...proxyEnv('tf-mod/scheduled-run-live', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: journal.file, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  const term = startClaude(terminal, { mod, env, cols: COLS, cwd });
  await expectTerminal(term.getByText(/review +release/)).toBeVisible({ timeout: 20_000 });

  const dir = path.join(cwd, '.worktrees/agent-qa');
  execFileSync('git', ['worktree', 'add', '-q', dir, '-b', 'agent-qa', 'origin/main'], { cwd });
  const stateFile = path.join(dir, '.state/scheduled/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'not-started', tries: 0 }));
  journal.write(`agent: start ${JSON.stringify({ kind: 'agent', name: 'qa', dir, stateFile })}`);
  await expect.poll(() => JSON.parse(readFileSync(stateFile, 'utf8')), { timeout: 20_000 }).toMatchObject({ state: 'working' });
  await expectTerminal(term.getByText(/agent qa/)).toBeVisible({ timeout: 20_000 });
  const complete = { state: 'complete', tries: 0, due: lastFire() };
  writeFileSync(stateFile, `${JSON.stringify(complete)}\n`);

  term.write('\x18');
  term.write('\t');
  await until(ringHolds(term, /#91 /));
  term.write('\x1b[A');
  await until(ringHolds(term, /tests running \(plain\)$/));
  await pressUntil(term, '\x1b[C', ROBOT_RING);
  term.write('\r');
  await expectTerminal(term.getByText('Esc close')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/qa +\d{4}-/)).toBeVisible({ timeout: 15_000 });
  await pressUntil(term, '\x1b[B', /^qa\b/);
  term.write('\r');
  await expectTerminal(term.getByText('Run qa now?')).toBeVisible({ timeout: 15_000 });
  // The dialog takes no keys for a moment after it shows: Down until the ring leaves Run, then back up to it.
  await expect
    .poll(
      () => {
        // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read the whole screen.
        const moved = term._getScreenText().includes('❯ 2. Cancel');
        if (!moved) {
          term.write('\x1b[B');
        }
        return moved;
      },
      { interval: 200 },
    )
    .toBe(true);
  await settle();
  term.write('\x1b[A');
  await expectTerminal(term.getByText('❯ 1. Run')).toBeVisible();
  term.write('\r');
  await expectTerminal(term.getByText('tf: qa is already running')).toBeVisible({ timeout: 15_000 });
  expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toEqual(complete);
}, 90_000);

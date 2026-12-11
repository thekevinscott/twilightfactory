/**
 * A robot button in the status row lists the scheduled agents in `agents/<name>/agent.json` with their next run, and runs one
 * now (#1239). Running one now asks tf's loop for the run, so it is delivered as a cron run is (#1253).
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { claudeSession, startClaude } from '../../claude-code.ts';
import { pressUntil } from '../../press-until.ts';

const COLS = 160;

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));

// The ring covers the emoji's two cells, the second read as a space.
const ROBOT_RING = /^🤖 ?$/;

const BRIEF = 'Spec brief: read README.md and report what is stale.';

type Term = ReturnType<typeof startClaude>;

// The focus ring draws its element in reverse video.
const ringed = (term: Term) => () =>
  Array.from({ length: 40 }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: COLS }, (__, col) => term._getCharAt(row, col))
      .filter(cell => cell.reverse)
      .map(cell => cell.data)
      .join(''),
  );

const ringHolds = (term: Term, pattern: RegExp) => () => ringed(term)().some(text => pattern.test(text));

const until = (check: () => boolean, timeout = 15_000) =>
  vi.waitFor(
    () => {
      if (!check()) {
        throw new Error('not yet');
      }
    },
    { timeout },
  );

// biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read the whole screen.
const dialogUp = (term: Term) => term._getScreenText().includes('Run qa now?');

const settle = () =>
  new Promise(resolve => {
    setTimeout(resolve, 300);
  });

// The next fire of `M H * * *` after now, read in UTC, as the drilldown shows it.
const nextDaily = (hour: number) => {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, 0));
  if (next.getTime() <= now.getTime()) {
    next.setUTCDate(next.getUTCDate() + 1);
  }
  return `${next.toISOString().slice(0, 10)} ${String(hour).padStart(2, '0')}:00 UTC`;
};

// The last fire of `0 H * * *` at or before now, in UTC.
const lastDaily = (hour: number) => {
  const now = new Date();
  const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, 0));
  if (last.getTime() > now.getTime()) {
    last.setUTCDate(last.getUTCDate() - 1);
  }
  return last.toISOString();
};

const stateFile = (cwd: string, name: string) => path.join(cwd, '.worktrees', `agent-${name}`, '.state', 'scheduled', 'agent.json');

// origin/main holds two agents, qa daily at 03:00 UTC and nightly daily at 22:00 UTC. Each ran before: its worktree
// keeps the state file of a finished run, due at its latest fire. A new agent counts as due, so without one tf's loop,
// which ticks scheduled agents (#1251), would start a run at a random point while the spec presses keys (#2868).
const withAgents = () => {
  const cwd = gitRepo();
  for (const [name, hour] of [
    ['nightly', 22],
    ['qa', 3],
  ] as const) {
    mkdirSync(path.join(cwd, 'agents', name), { recursive: true });
    writeFileSync(path.join(cwd, 'agents', name, 'agent.json'), JSON.stringify({ name, cron: `0 ${hour} * * *`, label: name }));
    writeFileSync(path.join(cwd, 'agents', name, 'system.md'), `# ${name}\n\n${BRIEF} (${name})\n`);
    mkdirSync(path.dirname(stateFile(cwd, name)), { recursive: true });
    writeFileSync(stateFile(cwd, name), `${JSON.stringify({ state: 'complete', tries: 0, due: lastDaily(hour) })}\n`);
  }
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, stdio: 'ignore' });
  git('add', 'agents');
  git('commit', '-q', '-m', 'agents');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  cpSync(path.join(root, '.claude/hooks'), path.join(cwd, '.claude/hooks'), { recursive: true });
  return cwd;
};

const start = (terminal: Parameters<typeof startClaude>[0], cwd: string, log: string) =>
  startClaude(terminal, {
    mod,
    env: { ...proxyEnv('claude-code/issue-row-robot-long', log), GH_TOKEN: 'gho_mod', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
    cols: COLS,
    cwd,
  });

// Up from the first issue to the status, then right past review and release to the robot button.
const openAgents = async (term: Term) => {
  await expectTerminal(term.getByText(/review +release/)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await until(ringHolds(term, /#91 /));
  term.write('\x1b[A');
  await until(ringHolds(term, /tests running \(plain\)$/));
  await pressUntil(term, '\x1b[C', ringHolds(term, ROBOT_RING), { timeout: 15_000 });
  term.write('\r');
  await expectTerminal(term.getByText('Esc close')).toBeVisible({ timeout: 15_000 });
};

// One session for the tests that use the repo's agents as committed and close what they open (#2933).
const shared = claudeSession(async terminal => {
  const { log } = await proxyRequests();
  const term = start(terminal, withAgents(), log);
  await expectTerminal(term.getByText(/release +🤖 +⚙/)).toBeVisible({ timeout: 15_000 });
  return { term };
});

/** The repo holds two scheduled agents, qa and nightly; the button sits in a fixed place on the status row. */
test('The status row shows a robot button between release and settings', async () => {
  const { term } = shared();
  await expectTerminal(term.getByText(/release +🤖 +⚙/)).toBeVisible({ timeout: 15_000 });
}, 60_000);

/** Each agent's next run is the next fire of its cron, shown in UTC. Esc closes the list and leaves the ring on the button. */
test('Enter on the robot button lists each scheduled agent with its next run, and Esc closes it', async () => {
  const { term } = shared();
  await openAgents(term);
  await expectTerminal(term.getByText(new RegExp(`nightly +${nextDaily(22)}`))).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(new RegExp(`qa +${nextDaily(3)}`))).toBeVisible();
  term.write('\x1b');
  await expectTerminal(term.getByText('Esc close')).notToBeVisible({ timeout: 15_000 });
  await until(ringHolds(term, ROBOT_RING));
  // Hand the keys back to the prompt, as the shared session started.
  term.write('\x1b');
  await until(() => !ringHolds(term, ROBOT_RING)());
}, 60_000);

/** An agent with `"active": false` reads as off in the list, in place of a next run its cron won't start (#2347). */
test('The robot list shows an inactive agent as off', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = withAgents();
  writeFileSync(path.join(cwd, 'agents', 'nightly', 'agent.json'), JSON.stringify({ name: 'nightly', cron: '0 22 * * *', label: 'nightly', active: false }));
  const term = start(terminal, cwd, log);
  await openAgents(term);
  await expectTerminal(term.getByText(/nightly +off\b/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(new RegExp(`qa +${nextDaily(3)}`))).toBeVisible();
}, 60_000);

/**
 * Run clears the `due` on qa's state file, and a state file with no `due` counts as due, so the scheduled machine starts
 * the run on tf's next tick. The mod itself sends no prompt for qa (#1253).
 */
test("Down rings a scheduled agent, and Enter on it asks to run it now; Run marks it due for tf's loop and starts nothing itself", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = withAgents();
  const qaState = stateFile(cwd, 'qa');
  const term = start(terminal, cwd, log);
  await openAgents(term);
  await expectTerminal(term.getByText(/qa +\d{4}-/)).toBeVisible({ timeout: 15_000 });
  await pressUntil(term, '\x1b[B', ringHolds(term, /^qa\b/), { timeout: 15_000 });
  term.write('\r');
  await expectTerminal(term.getByText('Run qa now?')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('❯ 1. Run')).toBeVisible();
  // The dialog drops keys for a moment after it shows, and a loaded runner stretched that past the 1 s poll that pressed
  // Down and Up around it, or let a late Down wrap past Cancel (#3460). Enter on Run until the dialog goes: a dropped
  // Enter leaves it up, and a spare one lands on the robot button and opens the list again.
  for (let press = 0; press < 10 && dialogUp(term); press += 1) {
    term.write('\r');
    await until(() => !dialogUp(term), 2000).catch(() => undefined);
  }
  await expectTerminal(term.getByText('Run qa now?')).notToBeVisible({ timeout: 15_000 });
  // A state file with no `due` counts as due, so the scheduled machine starts the run on tf's next tick.
  await expect.poll(() => JSON.parse(readFileSync(qaState, 'utf8')), { timeout: 15_000 }).toEqual({ state: 'complete', tries: 0 });
  await settle();
  expect(requestLog(log).some(({ body }) => body.includes(`${BRIEF} (qa)`))).toBe(false);
}, 60_000);

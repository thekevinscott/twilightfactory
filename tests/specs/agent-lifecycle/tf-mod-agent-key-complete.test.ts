/**
 * The a key and /clear on an issue whose agent already finished (#1461).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { clockTicks, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

const claims = (log: string, issue: number) =>
  requestLog(log).some(({ method, url, body }) => method === 'POST' && url.endsWith(`/issues/${issue}/labels`) && body.includes('"claim"'));

// #91 is labeled claim and complete: its agent ended, and its worktree's state file says so.
const finishedRepo = () => {
  const cwd = gitRepo();
  const dir = path.join(cwd, '.worktrees/issue-91');
  execFileSync('git', ['worktree', 'add', '-q', dir, '-b', 'issue-91', 'origin/main'], { cwd, stdio: 'ignore' });
  const stateFile = path.join(dir, '.state/agent/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'complete', tries: 1 }));
  return { cwd, stateFile };
};

/** An open issue always gets an agent, so a finished one has no "done" to guard. One press starts it (#1463, #1250). */
test.skip('a on an issue whose agent finished starts a new agent on one press', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const { cwd } = finishedRepo();
  const env = { ...proxyEnv('claude-code/issue-view-complete', log), GH_TOKEN: 'gho_mod', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('a');
  await expect.poll(() => claims(log, 91), { timeout: 15_000 }).toBe(true);
}, 60_000);

/** A session reset (/clear) leaves a finished agent alone, so a reset never restarts work that is done (#1461). */
test.skip('After /clear the mod starts no agent on an issue whose agent finished', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const { cwd, stateFile } = finishedRepo();
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const env = {
    ...proxyEnv('claude-code/issue-view-complete', log),
    GH_TOKEN: 'gho_mod',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    TF_REFRESH_MS: '300',
    TF_SYSTEMD_LOG: systemd,
  };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('/clear');
  await expectTerminal(term.getByText('/clear')).toBeVisible();
  term.write('\r');
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  // Four more clock ticks: the mod has refreshed several times since the reset.
  const ticked = clockTicks(systemd);
  await expect.poll(() => clockTicks(systemd), { timeout: 15_000 }).toBeGreaterThan(ticked + 3);
  expect(claims(log, 91)).toBe(false);
  expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ state: 'complete' });
}, 60_000);

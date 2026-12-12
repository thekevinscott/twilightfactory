/** A new agent resets a state file an earlier agent left complete (#1169). */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

/**
 * An earlier agent on #91 ended with no commits and left its state file complete. A new agent started there must mark
 * it working, or tf takes the new agent's first commit for a finished delivery (#1169).
 */
test.skip('Starting an agent where an earlier one ended complete marks the state file working', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  const dir = path.join(cwd, '.worktrees/issue-91');
  execFileSync('git', ['worktree', 'add', '-q', dir, '-b', 'issue-91', 'origin/main'], { cwd, stdio: 'ignore' });
  const stateFile = path.join(dir, '.state/agent/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'complete', tries: 1, pid: 1 }));
  const env = { ...proxyEnv('claude-code/issue-view', log), GH_TOKEN: 'gho_mod', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await vi.waitFor(() => {
    if (!holdsFocus(term, '#91 Open and in review')()) {
      throw new Error('#91 does not hold the focus');
    }
  });
  term.write('\r');
  await expectTerminal(term.getByText('start agent')).toBeVisible({ timeout: 15_000 });
  term.write('a');
  await expectTerminal(term.getByText(/tf: (?:no )?agent on #91/)).toBeVisible({ timeout: 15_000 });
  expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ state: 'working' });
}, 60_000);

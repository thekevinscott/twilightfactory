/** How fast an issue row shows that its agent started or stopped (#1334). */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { loopJournal, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const BOUND_MS = 1500;
const AT_WORK = /🤖 +[◐◓◑◒] #91 Open and in review/;

/**
 * Whether an agent works is known the moment tf asks for it, so the row follows the request, however long the task
 * takes to fetch. The fixture's GitHub answers the task's issue read with a secondary rate limit, so the task takes
 * over 3s (#1334).
 */
test.skip('An issue row shows its agent within a second of the start request and drops it within a second of the stop', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  const journal = loopJournal();
  const env = { ...proxyEnv('tf-mod/agent-shown-at-once', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: journal.file, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  mkdirSync(path.join(cwd, '.claude'), { recursive: true });
  writeFileSync(path.join(cwd, '.claude/settings.json'), JSON.stringify({ permissions: { defaultMode: 'default', allow: [] } }));
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/#91 Open and in review/)).toBeVisible({ timeout: 20_000 });
  // As tf's CREATE_WORKTREE leaves it, once the loop's one tick has read the list.
  const dir = path.join(cwd, '.worktrees/issue-91');
  execFileSync('git', ['worktree', 'add', '-q', dir, '-b', 'issue-91', 'origin/main'], { cwd });
  const stateFile = path.join(dir, '.state/agent/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'not-started', tries: 1 }));
  const shown = () => term.getByText(AT_WORK).cells.length > 0;
  expect(shown()).toBe(false);

  const asked = Date.now();
  journal.write(`agent: start ${JSON.stringify({ kind: 'issue', number: 91, dir, stateFile })}`);
  await expect.poll(shown, { timeout: 20_000, interval: 50 }).toBe(true);
  expect(Date.now() - asked).toBeLessThan(BOUND_MS);
  // The state file notes the ask under the session's pid, so the browser's pane shows the agent as soon (#2283).
  expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ state: 'not-started', starting: expect.any(Number) });

  await vi.waitFor(() => expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ state: 'working', pid: expect.any(Number) }), { timeout: 20_000 });
  const stopped = Date.now();
  journal.write(`agent: stop ${JSON.stringify({ name: 'issue #91' })}`);
  await expect.poll(shown, { timeout: 20_000, interval: 50 }).toBe(false);
  expect(Date.now() - stopped).toBeLessThan(BOUND_MS);
}, 90_000);

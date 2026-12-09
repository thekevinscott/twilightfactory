/** Repeated start requests for one issue start only one subagent (#1854). */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { loopJournal, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const TICKS = 3;
const TICK_MS = 1000;

/**
 * While GitHub is slow, the loop's wait for the state file to say working runs out, and each next tick asks for the
 * issue's agent again. The fixture's GitHub answers the first task read with a secondary rate limit, so the first
 * start takes over 3s, and the later asks must not start a second agent (#1854).
 */
test('Several ticks asking for an issue agent that is starting or working start only one subagent', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  const journal = loopJournal();
  const env = { ...proxyEnv('tf-mod/agent-shown-at-once', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: journal.file, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  mkdirSync(path.join(cwd, '.claude'), { recursive: true });
  writeFileSync(path.join(cwd, '.claude/settings.json'), JSON.stringify({ permissions: { defaultMode: 'default', allow: ['Bash(node:*)'] } }));
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/#91 Open and in review/)).toBeVisible({ timeout: 20_000 });
  const dir = path.join(cwd, '.worktrees/issue-91');
  execFileSync('git', ['worktree', 'add', '-q', dir, '-b', 'issue-91', 'origin/main'], { cwd });
  const stateFile = path.join(dir, '.state/agent/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'not-started', tries: 1 }));
  const request = `agent: start ${JSON.stringify({ kind: 'issue', number: 91, dir, stateFile })}`;
  const ticks = async () => {
    for (let tick = 0; tick < TICKS; tick += 1) {
      journal.write(request);
      await sleep(TICK_MS);
    }
  };
  const agents = () => requestLog(log).filter(({ url, body }) => url.includes('/v1/messages') && body.includes('Work on issue #91'));

  await ticks();
  await vi.waitFor(() => expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ state: 'working', pid: expect.any(Number) }), { timeout: 20_000 });
  await ticks();
  await vi.waitFor(() => expect(agents().length).toBeGreaterThan(0), { timeout: 20_000 });
  // Each subagent's first turn holds its task, and the fixture's answer keeps it busy for a minute.
  await sleep(3000);
  expect(agents()).toHaveLength(1);
}, 90_000);

/**
 * `tf run-agent <name> --json` asks tf's loop to run a scheduled agent now, through the same route the review site's pane
 * uses (#2108). The mod's robot popover runs it, so the mod and the browser share one copy of run-now (#2118).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

const STATE_FILE = '.worktrees/agent-nightly/.state/scheduled/agent.json';

// A checkout with one scheduled agent that ran already and is due again next year.
const setUp = () => {
  const cwd = gitRepo();
  mkdirSync(path.join(cwd, 'agents', 'nightly'), { recursive: true });
  writeFileSync(path.join(cwd, 'agents', 'nightly', 'agent.json'), JSON.stringify({ name: 'nightly', cron: '0 3 * * *' }));
  mkdirSync(path.dirname(path.join(cwd, STATE_FILE)), { recursive: true });
  writeFileSync(path.join(cwd, STATE_FILE), JSON.stringify({ state: 'complete', tries: 1, due: '2027-12-01T03:00:00.000Z' }));
  return cwd;
};

/**
 * The loop clears the agent's `due`, so its scheduled machine starts the run on the next tick, and the command prints the
 * loop's answer for the mod's toast. A name with no agent changes nothing and says so.
 */
test.skip("tf run-agent asks the loop to run a scheduled agent on its next tick and prints the loop's answer", async () => {
  const cwd = setUp();
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_run_agent' });
  const ask = (name: string) => JSON.parse(execFileSync(cli[0], [...cli.slice(1), 'run-agent', name, '--json'], { cwd, env, encoding: 'utf8' }));
  expect(ask('nightly')).toEqual({ queued: true, message: "nightly runs on tf's next tick" });
  expect(JSON.parse(readFileSync(path.join(cwd, STATE_FILE), 'utf8'))).toEqual({ state: 'complete', tries: 1 });
  expect(ask('ghost')).toEqual({ queued: false, message: 'ghost is not a scheduled agent' });
}, 60_000);

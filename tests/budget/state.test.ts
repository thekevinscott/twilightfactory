/**
 * The budget for `tf state --json`, which the mod reads every minute and gives up on after 30s (#836).
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

// `tf state --json`'s budget (#836): the mod reads it every minute and gives up after 30s. The fixture is a failed run on
// main with new commits, the longest chain of reads: the run, then head and the red issues, then the latest fix.
// Set on 2026-12-03 from a local replay run: a median of about 340ms.
const STATE_MS = 1000;

const READS = 5;

// `tf state` asks tf's loop, which reads GitHub for it (#1159).
const read = async (cwd: string, env: NodeJS.ProcessEnv) => {
  const started = performance.now();
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env, encoding: 'utf8' });
  return { elapsed: Math.round(performance.now() - started), state: JSON.parse(stdout).main.state as string };
};

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] as number;

/** The fixture is a failed run on main with new commits, the longest chain of reads. The median of five reads after a warm-up must stay under the budget, and each read must still return the right state. */
test.skip(`tf state --json reads main's state within ${STATE_MS}ms`, { timeout: 60_000 }, async () => {
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('state/fix-passed'), GH_TOKEN: 'gho_budget' });
  const { elapsed: warmUp } = await read(cwd, env);
  const reads: number[] = [];
  while (reads.length < READS) {
    const { elapsed, state } = await read(cwd, env);
    expect(state).toBe('STOP');
    reads.push(elapsed);
  }
  const elapsed = median(reads);
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limit can be ratcheted from them.
  console.log(`tf state --json in ms: median ${elapsed} (budget ${STATE_MS}); warm-up ${warmUp}, reads ${JSON.stringify(reads)}`);
  expect(elapsed, 'median ms for tf state --json').toBeLessThanOrEqual(STATE_MS);
});

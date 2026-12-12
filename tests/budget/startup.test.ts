/**
 * tf's start-up budget: how long from spawn to its first status row, and to a status past `checking` (#268). Kevin's aim is that tf starts and is ready almost at once.
 */
import { expect as expectTerminal, type Terminal } from 'curtaincall';
import { type TerminalFactory, test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';

// tf's start-up budget (#268): how long from spawn until tf shows its status row, and until that row has left `checking`.
// This file runs alone, after the other specs (SUITE=budget, see tests/vitest.config.ts), so their load doesn't move it.
// Limits set on 2026-12-01 from CI: about 1.3s to the first status with nothing else running (#274's launch A/B).
// Ratchet them down as #274 lands; Kevin's aim is that tf "should start up almost instantly and be ready almost instantly".
const FIRST_STATUS_MS = 2000;
const READY_MS = 2500;

// Launches measured after one warm-up, so the compile cache is on as it is for every start but a fresh install's first.
const LAUNCHES = 5;

const statusRow = /\srelease(?: due)?\s*$/m;
const checking = /⚪\s+checking/;

// Polls the screen every 10ms, finer than curtaincall's 100ms, so the times are the program's, not the poll's.
const until = async (term: Terminal, ready: (screen: string) => boolean) => {
  await vi.waitFor(
    () => {
      if (!term.isAlive) {
        throw new Error(`tf exited before it was ready:\n${term.toSnapshot()}`);
      }
      if (
        !ready(
          term
            .getViewableBuffer()
            .map(row => row.join(''))
            .join('\n'),
        )
      ) {
        throw new Error(`tf is not ready:\n${term.toSnapshot()}`);
      }
    },
    { timeout: 10_000, interval: 10 },
  );
  return performance.now();
};

const launch = async (terminal: TerminalFactory) => {
  const command = ['env', '-C', gitRepo(), ...cli, 'pi'].join(' ');
  const env = { ...proxyEnv('state/waiting'), GH_TOKEN: 'gho_budget' };
  const started = performance.now();
  const term = terminal(command, { env });
  const status = await until(term, screen => statusRow.test(screen));
  const ready = await until(term, screen => statusRow.test(screen) && !checking.test(screen));
  await expectTerminal(term.getByText(/🟢\s+tests running \(plain\)/)).toBeVisible();
  await term.kill();
  return { firstStatus: Math.round(status - started), ready: Math.round(ready - started) };
};

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] as number;

/** The median of five launches after one warm-up, so the compile cache is on as for any start but a fresh install's first. Soft asserts report both numbers when one fails. */
test.skip(`tf shows its first status within ${FIRST_STATUS_MS}ms and is ready within ${READY_MS}ms of starting`, { timeout: 60_000 }, async ({ terminal }) => {
  const warmUp = await launch(terminal);
  const launches: Awaited<ReturnType<typeof launch>>[] = [];
  while (launches.length < LAUNCHES) {
    launches.push(await launch(terminal));
  }
  const firstStatus = median(launches.map(l => l.firstStatus));
  const ready = median(launches.map(l => l.ready));
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limits can be ratcheted from them.
  console.log(
    `tf start-up in ms: median first status ${firstStatus} (budget ${FIRST_STATUS_MS}), ready ${ready} (budget ${READY_MS}); warm-up ${JSON.stringify(warmUp)}, launches ${JSON.stringify(launches)}`,
  );
  expect.soft(firstStatus, 'median ms from spawn to the first status row').toBeLessThanOrEqual(FIRST_STATUS_MS);
  expect.soft(ready, 'median ms from spawn to a status other than checking').toBeLessThanOrEqual(READY_MS);
});

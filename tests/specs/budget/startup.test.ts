import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

const BUDGET_MS = 1500;

const timeToStatus = async (terminal) => {
  const started = Date.now();
  const { term } = startTf(terminal, { fixture: 'pr-pane/green-recent', env: { GH_TOKEN: 'gho_pane' }, cols: 120 });
  await waitForStatus(term, /⚪\s+waiting/);
  const elapsed = Date.now() - started;
  await term.kill();
  return elapsed;
};

// The first launch fills jiti's and Node's on-disk caches, which a fresh container starts without.
test(`tf shows its first status within ${BUDGET_MS}ms of starting`, { timeout: 30_000 }, async ({ terminal }) => {
  await timeToStatus(terminal);
  const times = [await timeToStatus(terminal), await timeToStatus(terminal), await timeToStatus(terminal)];
  const [, median] = times.toSorted((a, b) => a - b);
  expect(median, `launches took ${times.join(', ')}ms`).toBeLessThanOrEqual(BUDGET_MS);
});

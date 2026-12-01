import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';
import { launch } from 'test-proxy';

const BUDGET_MS = 1500;

// Launches tf directly: startTf waits for the status row itself, so it cannot time how long that takes.
const timeToStatus = async (terminal) => {
  const started = Date.now();
  const term = launch(terminal, cli, proxySession('pr-pane/green-recent'), { env: { GH_TOKEN: 'gho_pane' }, cols: 120 });
  // The real first status: ⚪ checking shows before tf has read GitHub.
  await waitForStatus(term, /🟢/);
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

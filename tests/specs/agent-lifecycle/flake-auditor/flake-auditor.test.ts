/**
 * The `/flakes` command, which starts an agent that reads `tests.yml`'s history on `main` to find flaky tests (#520). A fake model
 * served from the fixture stands in for Claude.
 */
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, vi } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

// The agent dir points the flake auditor at a fake model served from the fixture, so no real Claude starts.
const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/flake-auditor/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const asksTheModel = ({ url }: { url: string }) => url.startsWith('https://llm.fixture/');

/**
 * The fake model's first turn lists the runs with tf's tool and its second stops. Each turn's request carries the result of the turn
 * before, so the second request holds the run list (#520).
 */
test.skip('/flakes starts the flake auditor, which reads the history of tests runs on main', async ({ terminal }) => {
  const requests = await proxyRequests();
  const { term } = await startTf(terminal, {
    fixture: 'flake-auditor/audit',
    log: requests.log,
    cols: 140,
    rows: 40,
    env: { GH_TOKEN: 'gho_flakes', PI_CODING_AGENT_DIR: agentDir() },
  });
  await expectTerminal(term.getByText('claude-opus-5-5')).toBeVisible();
  term.write('/flakes');
  // Commands typed during startup are held in the editor, so Enter is pressed until the auditor asks its model.
  await vi.waitFor(
    () => {
      if (requestLog(requests.log).some(asksTheModel)) {
        return;
      }
      term.keyEnter();
      throw new Error('the flake auditor has not started');
    },
    { timeout: 15_000, interval: 500 },
  );
  await vi.waitFor(() => expect(requestLog(requests.log).filter(asksTheModel).length).toBeGreaterThanOrEqual(2), { timeout: 30_000, interval: 200 });
  const [first, afterRuns] = requestLog(requests.log).filter(asksTheModel);
  expect(String(first?.body)).toContain('flaky');
  expect(String(afterRuns?.body)).toMatch(/\\n8 plain completed failure bbb 2026-11-24T01:00:00Z\b/);
  expect(String(afterRuns?.body)).toContain('https://github.com/thekevinscott/twilightfactory/actions/runs/8');
}, 45_000);

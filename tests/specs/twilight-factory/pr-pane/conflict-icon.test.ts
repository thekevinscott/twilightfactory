import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/conflict-resolver/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const isConflictCheck = ({ method, url }: { method: string; url: string }) => method === 'GET' && url.endsWith('/pulls/41');

// Pull request #41 conflicts and closes #40. The fake model ends the resolver at once, so no agent is on it.
test('It marks an open issue whose closing pull request conflicts with 💥', async ({ terminal }) => {
  const { term } = startTf(terminal, {
    fixture: 'pr-pane/conflicted',
    env: { GH_TOKEN: 'gho_conflicted', PI_CODING_AGENT_DIR: agentDir(), TF_POLL_MS: '50' },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#40\s+💥\s+Its pull request conflicts/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#39\s+🟢\s+Nobody is working on this/)).toBeVisible();
}, 30_000);

// #41 reads dirty on the first four conflict checks and clean on every later one, as if the resolver pushed a fix.
// 🟠 hides 💥 while the resolver runs, and on a loaded runner it can outlast one poll, so 💥 lasts four 3s polls.
test('It turns 💥 back into 🟢 once the pull request no longer conflicts', async ({ terminal }) => {
  const { term } = startTf(terminal, {
    fixture: 'pr-pane/conflict-cleared',
    env: { GH_TOKEN: 'gho_conflict_cleared', PI_CODING_AGENT_DIR: agentDir(), TF_POLL_MS: '3000' },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#40\s+💥\s+Its pull request conflicts/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#40\s+🟢\s+Its pull request conflicts/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#39\s+🟢\s+Nobody is working on this/)).toBeVisible();
}, 45_000);

// The same conflict, but the fake model keeps the resolver busy running `sleep`.
test('It shows 🟠 over 💥 while the conflict resolver works on the conflicted pull request', async ({ terminal }) => {
  const requests = await proxyRequests();
  const { term } = startTf(terminal, {
    fixture: 'pr-pane/conflicted-resolving',
    log: requests.log,
    env: { GH_TOKEN: 'gho_conflicted_resolving', PI_CODING_AGENT_DIR: agentDir(), TF_POLL_MS: '50' },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#40\s+🟠\s+Closed by the conflicted pull request/)).toBeVisible({ timeout: 15_000 });
  const checks = requestLog(requests.log).filter(isConflictCheck).length;
  await requests.next(() => requestLog(requests.log).filter(isConflictCheck).length > checks + 2);
  await expectTerminal(term.getByText(/#40\s+🟠\s+Closed by the conflicted pull request/)).toBeVisible();
  await expectTerminal(term.getByText(/#39\s+🟢\s+Nobody is working on this/)).toBeVisible();
}, 30_000);

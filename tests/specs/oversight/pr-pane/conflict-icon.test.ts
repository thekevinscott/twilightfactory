/**
 * The 🩹 icon on an issue whose closing pull request conflicts with main, so a conflict is visible in the pane (#240).
 */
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

/** Pull request #41 conflicts and closes #40. An unrelated issue keeps its own icon. */
test.skip('It marks an open issue whose closing pull request conflicts with 🩹', async ({ terminal }) => {
  const { term } = await startTf(terminal, {
    fixture: 'pr-pane/conflicted',
    env: { GH_TOKEN: 'gho_conflicted', PI_CODING_AGENT_DIR: agentDir(), TF_POLL_MS: '50' },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#40\s+🩹\s+Its pull request conflicts/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#39\s+●\s+Nobody is working on this/)).toBeVisible();
}, 30_000);

/**
 * #41 stays dirty until the spec has seen 🩹, then the session switches to a fixture where it is clean,
 * as if an agent pushed a fix. The icon must follow, or a fixed conflict would still look broken.
 */
test.skip('It turns 🩹 into 🏷️ once the pull request is still open but no longer conflicts', async ({ terminal }) => {
  const { term, log } = await startTf(terminal, {
    fixture: 'pr-pane/conflicted',
    env: { GH_TOKEN: 'gho_conflict_cleared', PI_CODING_AGENT_DIR: agentDir(), TF_POLL_MS: '50' },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#40\s+🩹\s+Its pull request conflicts/)).toBeVisible({ timeout: 15_000 });
  proxyEnv('pr-pane/conflict-cleared', log);
  await expectTerminal(term.getByText(/#40\s+🏷️\s+Its pull request conflicts/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#39\s+●\s+Nobody is working on this/)).toBeVisible();
}, 30_000);

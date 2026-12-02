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

// Pull request #41 conflicts and closes #40. The fake model keeps the resolver busy running `sleep`.
test('It marks the issue a conflicted pull request closes with 🔨 while the conflict resolver works on it', async ({ terminal }) => {
  const { term } = await startTf(terminal, {
    fixture: 'pr-pane/resolving',
    env: { GH_TOKEN: 'gho_resolving', PI_CODING_AGENT_DIR: agentDir(), TF_POLL_MS: '50' },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#40\s+🔨\s+Closed by the conflicted pull request/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#39\s+📥\s+Nobody is working on this/)).toBeVisible();
}, 30_000);

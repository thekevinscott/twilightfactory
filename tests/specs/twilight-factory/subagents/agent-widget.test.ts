import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/conflict-resolver/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

// The resolving fixture's fake model keeps the conflict resolver for #41 busy running `sleep`; the 🟡 on #40 shows it is running.
test("It keeps a running tf agent out of Pi's chat", async ({ terminal }) => {
  const { term } = await startTf(terminal, {
    fixture: 'pr-pane/resolving',
    env: { GH_TOKEN: 'gho_resolving', PI_CODING_AGENT_DIR: agentDir(), TF_POLL_MS: '50' },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#40\s+🟡/)).toBeVisible({ timeout: 15_000 });
  await expect(expectTerminal(term.getByText('conflict-resolver [fresh]')).toBeVisible({ timeout: 5000 })).rejects.toThrow();
  await expectTerminal(term.getByText('async subagent')).notToBeVisible();
}, 30_000);

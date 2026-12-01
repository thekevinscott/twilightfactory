import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/red-fixer/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const withFixer = (terminal, fixture: string, token: string) =>
  startTf(terminal, {
    fixture: `red-fixer/${fixture}`,
    env: { GH_TOKEN: token, PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
    cols: 120,
    rows: 40,
  }).term;

// The fake model's first turn runs `sleep 5`, so the fixer is still at work on #40.
test('An issue row with an agent at work shows the fixing phase', async ({ terminal }) => {
  const term = withFixer(terminal, 'working', 'gho_row_fixing');
  await expectTerminal(term.getByText(/#40\s+🟠\s+main is red at aaa\s+fixing/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#39\s+🟢\s+Nobody is working on this\s+\S/)).notToBeVisible();
}, 45_000);

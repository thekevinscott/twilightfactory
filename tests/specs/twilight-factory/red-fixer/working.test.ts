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

// No red issue is open on the first read, so the fixer starts; every later read lists #40, as if the fixer filed it.
// The fake model's first turn runs `sleep 5`, its second stops.
test('It marks the red issue with 🟠 while the red fixer works, and 🟢 once it finishes', async ({ terminal }) => {
  const { term } = await startTf(terminal, {
    fixture: 'red-fixer/working',
    env: { GH_TOKEN: 'gho_red_working', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#40\s+🟠\s+main is red at aaa/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#39\s+🟢\s+Nobody is working on this/)).toBeVisible();
  await expectTerminal(term.getByText(/#40\s+🟢\s+main is red at aaa/)).toBeVisible({ timeout: 20_000 });
}, 45_000);

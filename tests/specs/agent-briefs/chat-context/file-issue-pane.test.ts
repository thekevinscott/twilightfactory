/** Filing an issue from tf's chat refreshes the pane at once, without waiting for the next poll (#440). */
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { vi } from 'vitest';

// Pi's models list a fake model whose first turn files an issue with tf_file_issue and whose second stops.
const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/chat-context/file-issue-pane/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

/**
 * The pane's first issue list has #310; every later one also has the newly filed #311. tf refreshes once a minute by default, so
 * #311 showing within seconds means filing refreshed the pane.
 */
test.skip('An issue filed from the chat shows in the pane right away', async ({ terminal }) => {
  const { term } = await startTf(terminal, {
    fixture: 'chat-context/file-issue-pane',
    env: { GH_TOKEN: 'gho_file_issue_pane', PI_CODING_AGENT_DIR: agentDir() },
    cols: 120,
    rows: 30,
  });
  await expectTerminal(term.getByText(/#310\s+●/)).toBeVisible();
  await expectTerminal(term.getByText(/#311\s+●/)).notToBeVisible();
  // Typed text and Enter apart, so the editor has the line before submitting it.
  term.write('/model fake/fake');
  await expectTerminal(term.getByText('/model fake/fake')).toBeVisible();
  // The first Enter can go to the command's autocomplete; Enter in an empty editor does nothing.
  await vi.waitFor(
    async () => {
      term.write('\r');
      await expectTerminal(term.getByText('Model: fake')).toBeVisible({ timeout: 1000 });
    },
    { timeout: 10_000 },
  );
  term.write('file an issue: the status row flickers');
  await expectTerminal(term.getByText('file an issue: the status row flickers')).toBeVisible();
  term.write('\r');
  await expectTerminal(term.getByText('Filed it.')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#311\s+●/)).toBeVisible({ timeout: 5000 });
}, 45_000);

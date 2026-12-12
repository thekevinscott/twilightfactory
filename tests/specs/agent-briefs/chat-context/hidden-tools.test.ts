/** Tool calls in tf's chat stay hidden, so the conversation reads clean (#516). */
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { vi } from 'vitest';

// Pi's models list a fake model whose first turn runs `printf 'hidden-%s' output` with bash and whose second says "Ran it.".
const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/chat-context/hidden-tools/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

/** A fake model runs a bash command. Neither the command nor its output shows until Ctrl+O expands tool calls (#516). */
test.skip('It hides tool calls in the chat until Ctrl+O shows them', async ({ terminal }) => {
  const { term } = await startTf(terminal, {
    fixture: 'chat-context/hidden-tools',
    env: { GH_TOKEN: 'gho_hidden_tools', PI_CODING_AGENT_DIR: agentDir() },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#310\s+●/)).toBeVisible();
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
  term.write('run something');
  await expectTerminal(term.getByText('run something')).toBeVisible();
  term.write('\r');
  await expectTerminal(term.getByText('Ran it.')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('printf')).notToBeVisible();
  await expectTerminal(term.getByText('hidden-output')).notToBeVisible();
  term.write('\x0f');
  await expectTerminal(term.getByText('hidden-output')).toBeVisible({ timeout: 5000 });
  await expectTerminal(term.getByText("printf 'hidden-%s' output")).toBeVisible();
}, 45_000);

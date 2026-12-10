/**
 * tf's state shows only in the pane, never in Claude Code's footer (#743).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, loopJournal, startClaude } from '../../claude-code.ts';
import { expectOnScreen } from '../../screen.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const RUNS = 'api.github.com/repos/thekevinscott/twilightfactory/actions/workflows/tests.yml/runs';

const screen = (term: ReturnType<typeof startClaude>) =>
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read the whole screen.
  term._getScreenText();

/**
 * tf's state lives in the pane's top row; Claude Code's footer shows nothing from tf (#743, #133). After two refreshes the
 * status text appears once, with no `tf: tf` footer line.
 */
test("It keeps tf's state out of Claude Code's footer across a refresh", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const journal = loopJournal();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: journal.file };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  // The mod reads GitHub when the loop's journal says it changed (#749).
  await journal.refreshes(() => requestLog(loopLog(log)).filter(({ url }) => url.includes(RUNS)).length, 2);
  const text = screen(term);
  expect(text.replace(/\s+/g, ' ').slice(600, 2200)).toBe('DEBUG');
  expectOnScreen(text, /tests running \(plain\)/g, 1);
  expect(text).not.toMatch(/tf: tf/);
});

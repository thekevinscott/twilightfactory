/**
 * A spec file can start Claude Code with tf's mod once, before its tests, and run every test against that one session
 * (#2933). Claude Code takes about 1.5 s to start, so a file that starts it per test pays that on every test. The
 * session's loop must outlive each test, or the second test finds a mod with no loop to answer it.
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal, type Terminal } from 'curtaincall';
import { createTerminalFactory } from 'curtaincall/vitest';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { claudeVersion, loopJournal, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const terminals: Terminal[] = [];
let term: ReturnType<typeof startClaude>;
let log: string;
let journal: ReturnType<typeof loopJournal>;

beforeAll(async () => {
  ({ log } = await proxyRequests());
  journal = loopJournal();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: journal.file };
  term = startClaude(createTerminalFactory(terminals), { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
});

afterAll(async () => {
  for (const terminal of terminals) {
    await terminal.kill();
  }
});

/** The first test finds the pane the session drew before it, with the loop's state in it. */
test.skip('A test runs against the Claude Code session its file started before it', async () => {
  await expectTerminal(term.getByText(/#91 /)).toBeVisible();
  expect(terminals).toHaveLength(1);
});

/** The next test finds the same session, and the mod still reads tf's state from the session's loop. */
test.skip("A later test finds the same session, and the session's loop still answers it", async () => {
  expect(terminals).toHaveLength(1);
  await journal.refreshes(() => requestLog(loopLog(log)).length, 1);
  await expectTerminal(term.getByText(/#91 /)).toBeVisible();
  await expectTerminal(term.getByText('did not answer')).notToBeVisible();
});

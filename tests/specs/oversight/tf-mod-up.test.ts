/**
 * Up from an empty prompt moves the keys into the pane, and Escape gives them back (#573).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

/** After Escape, typed text lands in the prompt again, so the pane never traps the keyboard. */
test.skip('Up from an empty prompt gives the pane the keys on the newest open issue, and Escape hands them back', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#90 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x1b[A');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('\x1b');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(false);
  term.write('hello');
  await expectTerminal(term.getByText(/❯\shello/)).toBeVisible();
});

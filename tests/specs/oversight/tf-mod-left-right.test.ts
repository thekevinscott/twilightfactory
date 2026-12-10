/**
 * Left then right on a plain issue row leaves the pane and its focus where they were (#928).
 */
import { setTimeout as sleep } from 'node:timers/promises';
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

/**
 * The pr-pane/epics fixture: epic #120, then plain issue #90. A plain row has nothing to fold, so the two keys do nothing,
 * and up still moves from #90 to #120.
 */
test('Left then right on a plain issue row keeps the pane open with the ring on it', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/epics', log), GH_TOKEN: 'gho_epics' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/▸ .*#120 Nest the pane/)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
  term.write('\x1b[B');
  await expect.poll(holdsFocus(term, '#90 A plain issue')).toBe(true);
  term.write('\x1b[D');
  term.write('\x1b[C');
  await sleep(1000);
  await expectTerminal(term.getByText('#90 A plain issue')).toBeVisible();
  expect(holdsFocus(term, '#90 A plain issue')()).toBe(true);
  term.write('\x1b[A');
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
}, 60_000);

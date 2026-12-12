/** The a key on an epic's row claims the epic (#1134). */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

const claims = (log: string, issue: number) =>
  requestLog(log).some(({ method, url, body }) => method === 'POST' && url.endsWith(`/issues/${issue}/labels`) && body.includes('"claim"'));

/**
 * The pr-pane/epics fixture has open epic #120 with sub-issues. a on its row claims the epic, and tf runs its sub-
 * issues (#1134).
 */
test.skip("a on an epic's row adds claim to the epic", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('pr-pane/epics', log), GH_TOKEN: 'gho_epics' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#120 Nest the pane/)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#120 Nest the pane')).toBe(true);
  term.write('a');
  await expect.poll(() => claims(log, 120), { timeout: 15_000 }).toBe(true);
}, 60_000);

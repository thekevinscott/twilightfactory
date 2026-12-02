import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { vi } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

const settle = () =>
  new Promise(resolve => {
    setTimeout(resolve, 300);
  });

// Presses Up until the check holds, over the status row's other buttons on the way.
const walkUp = async (term: ReturnType<typeof startClaude>, check: () => boolean) => {
  for (let step = 0; step < 4 && !check(); step += 1) {
    term.write('\x1b[A');
    await settle();
  }
  await vi.waitFor(() => {
    if (!check()) { throw new Error('not yet'); }
  });
};

// The model's two first answers start an agent; every later one fails, so the agent keeps retrying, still running.
// Default mode: auto mode would stop the Agent call at a dialog and ask the model's host to review it.
test("It shows the session's running agent on the status row, and Enter on it opens the agent", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  mkdirSync(path.join(cwd, '.claude'));
  writeFileSync(path.join(cwd, '.claude/settings.local.json'), JSON.stringify({ permissions: { defaultMode: 'default' } }));
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('tf-mod/agent', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd });
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  term.submit('work on #90');
  await expectTerminal(term.getByText(/tests running \(plain\) +▶ Fix issue 90/)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await walkUp(term, holdsFocus(term, '▶ Fix issue 90'));
  term.write('\r');
  await expectTerminal(term.getByText('Work on issue #90.')).toBeVisible({ timeout: 15_000 });
});

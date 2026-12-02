import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

const isDispatch = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches');

// The status line under the prompt repeats the status, so only the pane's row, the first, counts.
const ringsStatus = (term: ReturnType<typeof startClaude>) => () => {
  const [first, ...rest] = term.getByText('tests running (plain)').cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return first !== undefined && [first, ...rest].filter(({ row }) => row === first.row).every(({ row, col }) => term._getCharAt(row, col).reverse);
};

const until = (check: () => boolean) =>
  vi.waitFor(() => {
    if (!check()) { throw new Error('not yet'); }
  });

const settle = () =>
  new Promise(resolve => {
    setTimeout(resolve, 300);
  });

// Presses the key until the check holds, over the status row's other buttons on the way.
const walk = async (term: ReturnType<typeof startClaude>, key: string, check: () => boolean) => {
  for (let step = 0; step < 4 && !check(); step += 1) {
    term.write(key);
    await settle();
  }
  await until(check);
};

// ctrl+x tab rings the first issue; Up walks back over the release and review buttons to the status, and Enter on that opens its menu.
const openMenu = async (term: ReturnType<typeof startClaude>) => {
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await until(holdsFocus(term, '#91 Open and in review'));
  await walk(term, '\x1b[A', ringsStatus(term));
  term.write('\r');
  await expectTerminal(term.getByText('measured run')).toBeVisible();
};

// The menu sits under the status row and its buttons: plain run, measured run, then auto mode.
const pickInMenu = async (term: ReturnType<typeof startClaude>, items: string[]) => {
  for (const item of items) {
    await walk(term, '\x1b[B', holdsFocus(term, item));
  }
  term.write('\r');
};

test('The status row opens a menu, and picking a run dispatches tests.yml on main', async ({ terminal }) => {
  const { log, next } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('pr-pane/status-menu', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await openMenu(term);
  await expectTerminal(term.getByText('plain run')).toBeVisible();
  await expectTerminal(term.getByText('auto agents: off')).toBeVisible();
  await pickInMenu(term, ['plain run', 'measured run']);
  const dispatch = await next(isDispatch);
  expect(JSON.parse(dispatch.body)).toEqual({ ref: 'main', inputs: { kind: 'measured' } });
  await expectTerminal(term.getByText('tf: started a measured run on main')).toBeVisible({ timeout: 15_000 });
});

test('The status menu turns auto mode on in .twilightfactory.toml', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('pr-pane/status-menu', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd });
  await openMenu(term);
  await pickInMenu(term, ['plain run', 'measured run', 'auto agents: off']);
  const config = path.join(cwd, '.twilightfactory.toml');
  await expect.poll(() => (existsSync(config) ? readFileSync(config, 'utf8') : ''), { timeout: 15_000 }).toContain('auto = true');
  await expectTerminal(term.getByText('tf: auto agents on')).toBeVisible();
  expect(requestLog(log).filter(isDispatch)).toEqual([]);
});

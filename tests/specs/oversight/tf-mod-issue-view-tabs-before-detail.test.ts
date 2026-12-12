/**
 * The issue view's tabs come from the pane's list, which tf already has, so they show before the slower issue detail
 * call returns (#1017).
 */
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const tfWith = (cli: string) => {
  const pkg = mkdtempSync(path.join(tmpdir(), 'tf-tabs-'));
  cpSync(mod, path.join(pkg, 'mod'), { recursive: true });
  mkdirSync(path.join(pkg, 'dist'));
  writeFileSync(path.join(pkg, 'dist/cli.js'), cli);
  return path.join(pkg, 'mod');
};

const snapshot = {
  repo: 'thekevinscott/twilightfactory',
  main: { state: 'GREEN' },
  issues: [{ number: 91, title: 'Open and in review', state: 'open', pullRequests: [95] }],
};

// `tf pane` lists issue #91 with pull request #95; `tf issue` never answers, so its detail never loads.
const stub = `const [command] = process.argv.slice(2);
if (command === 'pane') { process.stdout.write(${JSON.stringify(JSON.stringify({ state: snapshot }))}); }
else if (command === 'issue') { setTimeout(() => undefined, 600_000); }
else { process.exit(1); }
`;

const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

/**
 * `tf state` lists issue #91 with pull request #95, and `tf issue` never answers. The PR tab still shows beside Esc back
 * while the body reads loading.
 */
test.skip("The issue view draws its tabs from the list at once, before the issue's detail loads (#1017)", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod: tfWith(stub), env: { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('\r');
  await expectTerminal(term.getByText('#91 loading…')).toBeVisible({ timeout: 15_000 });

  const [back] = term.getByText('Esc back').cells;
  expect(term.getByText('PR #95').cells[0]?.row).toBe(back?.row);
});

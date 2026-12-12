/**
 * tf keeps a copy of every issue's state under the checkout's `.twilightfactory/` folder, and dirsql indexes it, so
 * issues can be queried with SQL without asking GitHub (#2659). The spec runs tf's loop on a fixture of issues and
 * queries the folder with dirsql's own CLI, with the schema tf links there.
 */
import { execFile } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const DIRSQL = fileURLToPath(new URL('../../../packages/twilight-factory/node_modules/.bin/dirsql', import.meta.url));

// Rows of `sql` over `cwd`'s tf folder, or none while the folder or its schema link is not there yet. dirsql's CLI
// anchors globs at a linked config's target, so it reads a copy of tf's link.
const query = async (cwd: string, sql: string): Promise<unknown[]> => {
  const config = path.join(cwd, '.twilightfactory/spec.dirsql.toml');
  try {
    copyFileSync(path.join(cwd, '.twilightfactory/dirsql.toml'), config);
    const { stdout } = await promisify(execFile)(DIRSQL, [sql, '-c', config], { cwd, encoding: 'utf8' });
    return JSON.parse(stdout);
  } catch {
    return [];
  }
};

/**
 * Each issue the loop hears of becomes a row with its title, body, state and labels, and a pull request does not.
 * The fixture's #9 is a pull request, and #10 a closed sub-issue its full issue history holds (#3399).
 */
test.skip('tf writes each issue to its folder, and dirsql reads them as the issues table', async () => {
  const cwd = gitRepo();
  startLoop(cwd, { ...process.env, ...proxyEnv('pane-issues/list'), GH_TOKEN: 'gho_issues_sql' });
  await expect
    .poll(() => query(cwd, 'SELECT number, title, body, state, labels FROM issues ORDER BY number'), { timeout: 20_000, interval: 500 })
    .toEqual([
      { number: 1, title: 'Blocks #3', body: '', state: 'open', labels: '[]' },
      { number: 3, title: 'Blocked', body: '', state: 'open', labels: '[]' },
      { number: 4, title: 'Its blocker closed', body: '', state: 'open', labels: '["bug"]' },
      { number: 5, title: 'An epic', body: '', state: 'open', labels: '[]' },
      { number: 6, title: 'A sub-issue', body: '', state: 'open', labels: '[]' },
      { number: 7, title: 'Iceboxed by name', body: '', state: 'open', labels: '["bug","icebox"]' },
      { number: 8, title: 'Iceboxed', body: '', state: 'open', labels: '["bug","icebox"]' },
      { number: 10, title: 'A closed sub-issue', body: '', state: 'closed', labels: '[]' },
    ]);
}, 40_000);

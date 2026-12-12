/**
 * The pull-request and train machines are to read their open pull requests from tf's copy on disk instead of from
 * GitHub (#3386). They need four facts the copy did not hold: whether a pull request is a draft, whether auto-merge is
 * on, its labels, and its GraphQL node id, which marking it ready and turning on auto-merge take (#3403). The spec runs
 * tf's loop on a fixture of two pull requests and reads those columns with dirsql's own CLI.
 */
import { execFile } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, test } from 'vitest';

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

/** The fixture holds #12, merged, and #13, an open draft with auto-merge on and two labels. */
describe.skip('pull requests on disk, as the machines read them', () => {
  /** Each pull request's row carries its node id, draft flag, auto-merge and labels, as the machines need them. */
  test('the pull_requests table holds node_id, draft, auto_merge and labels', async () => {
    const cwd = gitRepo();
    startLoop(cwd, { ...process.env, ...proxyEnv('pull-request-files/list'), GH_TOKEN: 'gho_pull_requests_machine_fields' });
    await expect
      .poll(() => query(cwd, 'SELECT number, node_id, draft, auto_merge, labels FROM pull_requests ORDER BY number'), { timeout: 20_000, interval: 500 })
      .toEqual([
        { number: 12, node_id: 'PR_kwDOAAAA12', draft: 0, auto_merge: 0, labels: '[]' },
        { number: 13, node_id: 'PR_kwDOAAAA13', draft: 1, auto_merge: 1, labels: '["claim","icebox"]' },
      ]);
  }, 40_000);
});

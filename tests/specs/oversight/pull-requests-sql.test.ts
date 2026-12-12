/**
 * tf keeps a copy of every pull request in the repository, open, closed and merged, under the checkout's
 * `.twilightfactory/` folder, and dirsql indexes it, so pull requests can be queried with SQL and joined with issues
 * and runs without asking GitHub (#2694). The spec runs tf's loop on a fixture of two pull requests and queries the
 * folder with dirsql's own CLI, with the schema tf links there.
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

/** The fixture holds #12, merged and fixing #3 with a comment and a review comment, and #13, still open. */
describe.skip('pull requests on disk', () => {
  /**
   * On its first run tf back-fills every pull request, merged ones included, with its branches, head commit, state,
   * merge time and merge commit.
   */
  test('tf writes each pull request to its folder, and dirsql reads them as the pull_requests table', async () => {
    const cwd = gitRepo();
    startLoop(cwd, { ...process.env, ...proxyEnv('pull-request-files/list'), GH_TOKEN: 'gho_pull_requests_sql' });
    await expect
      .poll(
        () =>
          Promise.all([
            query(cwd, 'SELECT number, title, author, head, base, head_sha, state, merged_at, merge_commit FROM pull_requests ORDER BY number'),
            query(cwd, 'SELECT pull_request, issue FROM pull_request_fixes ORDER BY pull_request'),
            query(cwd, 'SELECT id, pull_request, kind, author, body, path FROM pull_request_comments ORDER BY id'),
          ]),
        { timeout: 20_000, interval: 500 },
      )
      .toEqual([
        [
          {
            number: 12,
            title: 'Unblock #3',
            author: 'thekevinbot',
            head: 'issue-3',
            base: 'main',
            head_sha: 'a'.repeat(40),
            state: 'merged',
            merged_at: '2026-12-08T12:00:00Z',
            merge_commit: 'c'.repeat(40),
          },
          {
            number: 13,
            title: 'Still open',
            author: 'thekevinbot',
            head: 'issue-4',
            base: 'main',
            head_sha: 'b'.repeat(40),
            state: 'open',
            merged_at: null,
            merge_commit: null,
          },
        ],
        [
          { pull_request: 12, issue: 3 },
          { pull_request: 13, issue: 4 },
        ],
        [
          { id: 501, pull_request: 12, kind: 'comment', author: 'thekevinscott', body: 'Looks right.', path: null },
          { id: 601, pull_request: 12, kind: 'review', author: 'thekevinscott', body: 'Name this better.', path: 'src/a.ts' },
        ],
      ]);
  }, 40_000);
});

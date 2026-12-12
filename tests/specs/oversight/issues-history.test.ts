/**
 * tf's local copy of the issues under `.twilightfactory/issues/` holds every issue in the repository, open and closed,
 * with all its comments, not only what tf heard while it ran (#2693). The bug-rate measurement needs that history
 * (#2688). The first run fills it from GitHub's paginated issue and comment lists; later runs fetch only what is newer
 * than the newest item on disk. The specs run tf's loop on a fixture and read the copy with dirsql's own CLI.
 */
import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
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

/** The fixture has open issue #1, issue #2 closed before tf started, and pull request #3, each with one comment. */
describe.skip('The local issue copy', () => {
  /** A closed issue no machine ever sees, and comments made before tf started, still land in the copy. */
  test('holds every issue, closed ones included, with comments from before tf started', async () => {
    const cwd = gitRepo();
    startLoop(cwd, { ...process.env, ...proxyEnv('issues-history'), GH_TOKEN: 'gho_issues_history' });
    await expect
      .poll(
        async () => ({
          issues: await query(cwd, 'SELECT number, title, state FROM issues ORDER BY number'),
          comments: await query(cwd, 'SELECT id, issue, body FROM issue_comments ORDER BY id'),
        }),
        { timeout: 20_000, interval: 500 },
      )
      .toEqual({
        issues: [
          { number: 1, title: 'Still open', state: 'open' },
          { number: 2, title: 'Closed before tf started', state: 'closed' },
        ],
        comments: [
          { id: 101, issue: 2, body: 'On the closed issue' },
          { id: 103, issue: 1, body: 'On the open issue' },
        ],
      });
  }, 40_000);

  /**
   * Each issue's epic, its count of open blockers and why it closed land in the copy too, so the pane can build its
   * rows, epics and progress from the table alone instead of GitHub's open issue list (#3404, #3389). In the fixture,
   * #2 sits under #1, has one open blocker and was closed as completed.
   */
  test("holds each issue's epic, open blockers and close reason", async () => {
    const cwd = gitRepo();
    startLoop(cwd, { ...process.env, ...proxyEnv('issues-history'), GH_TOKEN: 'gho_issues_links' });
    await expect
      .poll(() => query(cwd, 'SELECT number, parent, blocked_by, state_reason FROM issues ORDER BY number'), { timeout: 20_000, interval: 500 })
      .toEqual([
        { number: 1, parent: null, blocked_by: 0, state_reason: null },
        { number: 2, parent: 1, blocked_by: 1, state_reason: 'completed' },
      ]);
  }, 40_000);

  /** A copy already on disk is not read again from the start: tf asks GitHub only for what changed since its newest item. */
  test('fetches only what is newer than the newest issue and comment on disk', async () => {
    const cwd = gitRepo();
    const dir = path.join(cwd, '.twilightfactory/issues');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, '2.json'),
      JSON.stringify({
        number: 2,
        title: 'Closed before tf started',
        state: 'closed',
        updatedAt: '2026-02-01T00:00:00Z',
        comments: [{ id: 101, issue: 2, body: 'On the closed issue', createdAt: '2026-01-15T00:00:00Z', updatedAt: '2026-01-15T00:00:00Z' }],
      }),
    );
    const requests = await proxyRequests();
    startLoop(cwd, { ...process.env, ...proxyEnv('issues-history', requests.log), GH_TOKEN: 'gho_issues_since' });
    const reads = () =>
      requestLog(loopLog(requests.log))
        .filter(({ method }) => method === 'GET')
        .map(({ url }) => new URL(url))
        .filter(({ pathname }) => pathname.endsWith('/issues') || pathname.endsWith('/issues/comments'))
        .filter(({ searchParams }) => searchParams.get('sort') === 'updated' && searchParams.get('direction') === 'asc')
        .map(({ pathname, searchParams }) => `${pathname.split('/').at(-1)} since=${searchParams.get('since')}`);
    await expect.poll(reads, { timeout: 20_000, interval: 500 }).toEqual(['issues since=2026-02-01T00:00:00Z', 'comments since=2026-01-15T00:00:00Z']);
  }, 40_000);
});

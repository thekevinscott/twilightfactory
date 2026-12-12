/**
 * tf keeps each open pull request's file diffs in its local copy of the pull requests, under the checkout's
 * `.twilightfactory/` folder, and reads them from there: every GitHub read comes from that copy, and gh only keeps it
 * current (#3402, #3273). The spec runs tf's loop on fixtures with open pull requests and checks the copy over dirsql,
 * and that an issue's pull request diff reaches `tf issue` with no direct read of its files.
 */
import { execFile } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, test } from 'vitest';
import { stubBin } from '../../claude-code.ts';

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

/** An open pull request's changed files, as tf copies them from GitHub (#3402). */
describe('pull request diffs on disk', () => {
  /**
   * pull-request-files/list holds #13, open, which changes src/a.ts and adds a binary logo GitHub gives no patch for,
   * and #12, merged. dirsql reads #13's files as the pull_request_files table, each with its line counts and patch.
   */
  test("tf copies an open pull request's files, and dirsql reads them as the pull_request_files table", async () => {
    const cwd = gitRepo();
    startLoop(cwd, { ...process.env, ...proxyEnv('pull-request-files/list'), GH_TOKEN: 'gho_pull_request_diffs' });
    await expect
      .poll(() => query(cwd, 'SELECT pull_request, path, additions, deletions, patch FROM pull_request_files ORDER BY path'), {
        timeout: 20_000,
        interval: 500,
      })
      .toEqual([
        { pull_request: 13, path: 'assets/logo.png', additions: 0, deletions: 0, patch: null },
        {
          pull_request: 13,
          path: 'src/a.ts',
          additions: 2,
          deletions: 1,
          patch: '@@ -1 +1,2 @@\n-export const a = 1;\n+export const a = 2;\n+export const b = 3;',
        },
      ]);
  }, 40_000);
});

/** The issue view's PR and Diff tabs take the pull request's diff from tf's copy, not from GitHub (#3402). */
describe("an issue's pull request diff", () => {
  /**
   * Issue #91 in claude-code/issue-tabs has pull request #95 open, which changes one line of packages/pane/markdown.ts.
   * `tf issue 91` shows that diff and its size once tf's copy holds it. The proxy refuses a plain read of a pull
   * request's files, so the diff can only come from the copy.
   */
  test("tf issue shows the pull request's diff from tf's copy", async () => {
    const cwd = gitRepo();
    const { log } = await proxyRequests();
    const env = startLoop(cwd, {
      ...process.env,
      ...proxyEnv('claude-code/issue-tabs', log),
      GH_TOKEN: 'gho_issue_diff',
      PATH: `${stubBin()}:${process.env.PATH}`,
    });
    const show = async () => {
      try {
        const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'issue', '91', '--json'], { cwd, env, encoding: 'utf8', timeout: 20_000 });
        const { pullRequest } = JSON.parse(stdout) as { pullRequest?: { number: number; diff: string[]; additions: number; deletions: number } };
        return pullRequest && { number: pullRequest.number, diff: pullRequest.diff, additions: pullRequest.additions, deletions: pullRequest.deletions };
      } catch {
        // The loop isn't answering yet; poll again.
      }
    };
    await expect.poll(show, { timeout: 30_000, interval: 1000 }).toEqual({
      number: 95,
      diff: [
        'diff --git a/packages/pane/markdown.ts b/packages/pane/markdown.ts',
        '@@ -1,3 +1,3 @@',
        '-export const draw = (text: string) => text;',
        '+export const draw = (text: string) => markdown(text);',
        ' ',
      ],
      additions: 1,
      deletions: 1,
    });
  }, 60_000);
});

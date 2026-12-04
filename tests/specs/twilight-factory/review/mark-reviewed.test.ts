import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { repo } from './review-repos.ts';

// origin still names GitHub, as tf reads it; pushes go to a bare repo of the test's own.
const pushable = () => {
  const made = repo();
  const bare = mkdtempSync(path.join(tmpdir(), 'tf-review-origin-'));
  execFileSync('git', ['init', '-q', '--bare', bare]);
  execFileSync('git', ['config', 'remote.origin.pushurl', bare], { cwd: made.dir });
  return { ...made, bare };
};

const markReviewed = async (cwd: string, sha: string, comments: string, log: string) => {
  const env = { ...process.env, ...proxyEnv('review/mark-reviewed', log), GH_TOKEN: 'gho_review' };
  const args = [...cli.slice(1), 'mark-reviewed', sha, '--comments', comments];
  return (await promisify(execFile)(cli[0], args, { cwd, env, encoding: 'utf8' })).stdout;
};

test('mark-reviewed pushes a review record for the commit on its own branch and opens a PR with auto-merge on', async () => {
  const { dir, head, bare } = pushable();
  const { log } = await proxyRequests();
  const date = new Date().toISOString().slice(0, 10);
  const name = `${date}-${head.slice(0, 7)}`;
  const stdout = await markReviewed(dir, head, 'The parser needs a test for negatives.', log);
  expect(stdout).toContain('https://github.com/thekevinscott/twilightfactory/pull/901');

  const git = (...args: string[]) => execFileSync('git', args, { cwd: bare, encoding: 'utf8' }).trim();
  const branch = `review-${name}`;
  expect(git('rev-parse', `${branch}^`)).toBe(head);
  expect(git('diff', '--name-only', head, branch)).toBe(`reviews/${name}.md`);
  const record = git('show', `${branch}:reviews/${name}.md`);
  expect(record).toMatch(new RegExp(`^---\\ncommit: ${head}\\n---\\n`));
  expect(record).toContain('The parser needs a test for negatives.');

  const requests = requestLog(log);
  const created = requests.find(({ method, url }) => method === 'POST' && url.endsWith('/repos/thekevinscott/twilightfactory/pulls'));
  expect(JSON.parse(created?.body ?? '{}')).toMatchObject({ head: branch, base: 'main' });
  const autoMerge = requests.find(({ body }) => body.includes('EnableAutoMerge'));
  expect(JSON.parse(autoMerge?.body ?? '{}').variables).toMatchObject({ pullRequestId: 'PR_kwDOreview901', mergeMethod: 'MERGE' });
});

test('With no comments the record says so', async () => {
  const { dir, head, bare } = pushable();
  const { log } = await proxyRequests();
  const name = `${new Date().toISOString().slice(0, 10)}-${head.slice(0, 7)}`;
  await markReviewed(dir, head, '', log);
  const record = execFileSync('git', ['show', `review-${name}:reviews/${name}.md`], { cwd: bare, encoding: 'utf8' });
  expect(record).toContain('No comments.');
});

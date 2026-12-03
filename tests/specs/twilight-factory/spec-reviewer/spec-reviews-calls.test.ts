import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

// The mod runs `tf spec-reviews` every minute in a new process, so no ETag cache saves it a call (#739).
const MERGED = 80;
const BUDGET = 5;

const write = (dir: string, file: string, body: unknown) => {
  const target = path.join(dir, 'api.github.com', file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, JSON.stringify(body));
};

// A day of merges: #1 modifies a spec, the rest change only source. Answered both by REST and by GraphQL.
const manyMerged = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-many-merged-'));
  const at = new Date().toISOString();
  const numbers = Array.from({ length: MERGED }, (_, index) => index + 1);
  const file = (number: number) => (number === 1 ? 'tests/specs/gh/gh.test.ts' : `packages/gh/src/file-${number}.ts`);
  const repo = 'repos/thekevinscott/twilightfactory';
  write(dir, `${repo}/pulls.json`, numbers.map(number => ({
    number,
    title: `Merged #${number}`,
    body: `Fixes #${number + 1000}`,
    html_url: `https://github.com/thekevinscott/twilightfactory/pull/${number}`,
    draft: false,
    user: { login: 'thekevinbot' },
    head: { ref: `branch-${number}`, sha: `sha${number}` },
    base: { ref: 'main' },
    created_at: at,
    updated_at: at,
    closed_at: at,
    merged_at: at,
  })));
  for (const number of numbers) {
    write(dir, `${repo}/pulls/${number}/files.json`, [{ sha: '0', filename: file(number), status: 'modified' }]);
    write(dir, `${repo}/issues/${number}/comments?per_page=100.json`, []);
    write(dir, `${repo}/issues/${number}/comments.json`, { id: number, body: 'ok' });
  }
  write(dir, 'graphql#MergedPullRequests.json', {
    data: {
      repository: {
        pullRequests: {
          nodes: numbers.map(number => ({
            number,
            body: `Fixes #${number + 1000}`,
            url: `https://github.com/thekevinscott/twilightfactory/pull/${number}`,
            mergedAt: at,
            files: { nodes: [{ path: file(number), changeType: 'MODIFIED' }] },
          })),
        },
      },
    },
  });
  // biome-ignore lint/security/noSecrets: a fixture file name
  write(dir, 'graphql#PullRequestComments.json', { data: { repository: { pr1: { number: 1, comments: { nodes: [] } } } } });
  return dir;
};

test('One `tf spec-reviews` run over a day of merged pull requests spends a handful of GitHub calls', async () => {
  const { log } = await proxyRequests();
  const env = { ...process.env, ...proxyEnv(manyMerged(), log), GH_TOKEN: 'gho_spec_reviews_calls' };
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'spec-reviews', '--json'], { cwd: gitRepo(), env, encoding: 'utf8' });
  expect(JSON.parse(stdout).map(({ number }: { number: number }) => number)).toEqual([1]);
  const calls = requestLog(log).filter(({ url }) => url.startsWith('https://api.github.com/'));
  expect(calls.length).toBeLessThanOrEqual(BUDGET);
}, 30_000);

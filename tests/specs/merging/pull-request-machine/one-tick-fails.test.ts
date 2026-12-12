/**
 * One pull request whose tick fails must not stop the others (#1597). `tf run` on three open pull requests without
 * auto-merge, where every read of #2's comments answers a server error (#2370). That a rate limit stops all calls until
 * its reset is rate-limit/rate-limit.test.ts's.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const write = (file: string, body: unknown) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(body));
};

const listed = (number: number) => ({
  number,
  node_id: `PR_${number}`,
  title: `Pull request ${number}`,
  body: null,
  head: { ref: `b${number}`, sha: `sha${number}` },
  base: { ref: 'main' },
  html_url: `https://github.com/thekevinscott/twilightfactory/pull/${number}`,
  draft: false,
  user: { login: 'thekevinbot' },
  auto_merge: null,
  labels: [],
  created_at: '2020-01-01T00:00:00Z',
  updated_at: '2020-01-01T00:00:00Z',
});

const fixture = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-one-tick-fails-'));
  const api = path.join(dir, 'api.github.com');
  const repo = path.join(api, 'repos', 'thekevinscott', 'twilightfactory');
  write(path.join(repo, 'pulls.json'), [listed(1), listed(2), listed(3)]);
  write(path.join(repo, 'issues.json'), []);
  write(path.join(repo, 'issues', '1', 'comments.json'), []);
  write(path.join(repo, 'issues', '2', 'comments.500.json'), { message: 'Server Error' });
  write(path.join(repo, 'issues', '3', 'comments.json'), []);
  write(path.join(api, 'graphql.json'), { data: {} });
  // biome-ignore lint/security/noSecrets: a fixture file name, not a secret.
  write(path.join(api, 'graphql#Conflicts.json'), { data: { repository: { pullRequests: { nodes: [] } } } });
  return dir;
};

const isEnable = ({ url, body }: { url: string; body: string }) => url.endsWith('/graphql') && String(body).includes('enablePullRequestAutoMerge');

/**
 * #2's failure is reported, and #1 and #3 still get auto-merge. With merge unset, since under trains tf leaves a
 * feeder's auto-merge off (#1802).
 */
test.skip('A pull request whose reads fail is reported, and the others still get auto-merge', async () => {
  const requests = await proxyRequests();
  const env = { ...process.env, ...proxyEnv(fixture(), requests.log), GH_TOKEN: 'gho_one_tick_fails', XDG_RUNTIME_DIR: runtimeDir() };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  const out = { text: '' };
  child.stdout?.on('data', (chunk: Buffer) => {
    out.text += chunk.toString();
  });
  const enabled = () =>
    requestLog(requests.log)
      .filter(isEnable)
      .map(({ body }) => JSON.parse(String(body)).variables.pullRequestId as string);
  await expect.poll(() => new Set(enabled()), { timeout: 30_000 }).toEqual(new Set(['PR_1', 'PR_3']));
  await expect.poll(() => out.text, { timeout: 10_000 }).toMatch(/^tf: pull request #2: /m);
  expect(out.text).not.toMatch(/^tf: pull request #[13]: /m);
  expect(enabled()).not.toContain('PR_2');
}, 60_000);

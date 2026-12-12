/**
 * The pull request tick reads every open pull request's conflicts in one GraphQL query. A pull request's REST answer
 * embeds the repository, which changes on every push to any branch, so its ETag never holds in a busy hour. A read per
 * open pull request per tick spent the rate limit (#1139). Run through `tf run` on three open pull requests with
 * auto-merge on, where #2 conflicts (#2370).
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

const write = (file: string, body: unknown) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(body));
};

const listed = (number: number) => ({
  number,
  node_id: `PR_${number}`,
  title: `Pull request ${number}`,
  body: null,
  head: { ref: `b${number}`, sha: 'abc' },
  base: { ref: 'main' },
  html_url: `https://github.com/thekevinscott/twilightfactory/pull/${number}`,
  draft: false,
  user: { login: 'thekevinbot' },
  auto_merge: { merge_method: 'merge' },
  labels: [],
  created_at: '2020-01-01T00:00:00Z',
  updated_at: '2020-01-01T00:00:00Z',
});

const fixture = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-tick-reads-'));
  const api = path.join(dir, 'api.github.com');
  const repo = path.join(api, 'repos', 'thekevinscott', 'twilightfactory');
  write(path.join(repo, 'pulls.json'), [listed(1), listed(2), listed(3)]);
  write(path.join(repo, 'issues.json'), []);
  for (const number of [1, 2, 3]) {
    write(path.join(repo, 'issues', String(number), 'comments.json'), []);
    write(path.join(repo, 'pulls', `${number}.json`), { mergeable_state: 'clean' });
  }
  const nodes = [
    { number: 1, mergeable: 'MERGEABLE' },
    { number: 2, mergeable: 'CONFLICTING' },
    { number: 3, mergeable: 'UNKNOWN' },
  ];
  write(path.join(api, 'graphql.json'), { data: {} });
  // biome-ignore lint/security/noSecrets: a fixture file name, not a secret.
  write(path.join(api, 'graphql#Conflicts.json'), { data: { repository: { pullRequests: { nodes } } } });
  return dir;
};

interface Sent {
  method: string;
  url: string;
  body: string;
}

const disables = ({ url, body }: Sent) => url.endsWith('/graphql') && String(body).includes('disablePullRequestAutoMerge');

/**
 * Three pull requests cost the conflict query and no single reads, and the conflicting one still goes to its agent's
 * first step: auto-merge off.
 */
test.skip('Ticking every open pull request reads their conflicts in one query, not one read each', async () => {
  const { log } = await proxyRequests();
  startLoop(gitRepo(), { ...process.env, ...proxyEnv(fixture(), log), GH_TOKEN: 'gho_tick_reads' });
  const sent = () => requestLog(loopLog(log)) as Sent[];
  await expect.poll(() => sent().filter(disables).length, { timeout: 30_000 }).toBeGreaterThan(0);
  expect(
    sent()
      .filter(disables)
      .every(({ body }) => String(body).includes('PR_2')),
  ).toBe(true);
  expect(sent().filter(({ method, url }) => method === 'GET' && /\/pulls\/\d+(?:\?|$)/.test(url))).toEqual([]);
  expect(sent().filter(({ url, body }) => url.endsWith('/graphql') && String(body).includes('query Conflicts')).length).toBeGreaterThan(0);
}, 60_000);

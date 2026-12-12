/**
 * A merge state tf read for a pull request's old head says nothing about its new one. After an agent's merge of main is
 * pushed, tf's copy can still say the pull request conflicts until gh's next poll, and tf started a second conflict
 * agent on it (#3572). Run through `tf run` on two open pull requests with auto-merge on, both read as conflicting:
 * #1 for the head it has, #2 for a head it no longer has.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

const write = (file: string, body: unknown) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(body));
};

const listed = (number: number, sha: string) => ({
  number,
  node_id: `PR_${number}`,
  title: `Pull request ${number}`,
  body: null,
  head: { ref: `b${number}`, sha },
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
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-stale-merge-state-'));
  const api = path.join(dir, 'api.github.com');
  const repo = path.join(api, 'repos', 'thekevinscott', 'twilightfactory');
  write(path.join(repo, 'pulls.json'), [listed(1, 'one'), listed(2, 'merged-main')]);
  write(path.join(repo, 'issues.json'), []);
  for (const number of [1, 2]) {
    write(path.join(repo, 'issues', String(number), 'comments.json'), []);
  }
  const nodes = [
    { number: 1, headRefOid: 'one', mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' },
    { number: 2, headRefOid: 'before-merge', mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' },
  ];
  write(path.join(api, 'graphql.json'), { data: {} });
  // biome-ignore lint/security/noSecrets: a fixture file name, not a secret.
  write(path.join(api, 'graphql#Conflicts.json'), { data: { repository: { pullRequests: { nodes } } } });
  return dir;
};

interface Sent {
  url: string;
  body: string;
}

const disables =
  (id: string) =>
  ({ url, body }: Sent) =>
    url.endsWith('/graphql') && String(body).includes('disablePullRequestAutoMerge') && String(body).includes(id);

/**
 * tf turns auto-merge off on #1, which conflicts at its head, and leaves #2 alone: its conflict was read for a head
 * it no longer has (#3572).
 */
test.skip('A pull request read as conflicting for an older head does not count as conflicting', async () => {
  const { log } = await proxyRequests();
  startLoop(gitRepo(), { ...process.env, ...proxyEnv(fixture(), log), GH_TOKEN: 'gho_stale_merge_state', TF_REFRESH_MS: '200' });
  const sent = () => requestLog(loopLog(log)) as Sent[];
  await expect.poll(() => sent().filter(disables('PR_1')).length, { timeout: 30_000 }).toBeGreaterThan(0);
  expect(sent().filter(disables('PR_2'))).toEqual([]);
}, 60_000);

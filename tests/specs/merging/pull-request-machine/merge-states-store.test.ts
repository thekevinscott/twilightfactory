/**
 * The pull request machine reads every open pull request's merge state (whether it conflicts, whether GitHub blocks it)
 * from tf's local copy, which gh's poll keeps current, rather than asking GitHub on each tick (#3400, #3273). Run through
 * `tf run` on two open pull requests with auto-merge on, where #2 conflicts.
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
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-merge-states-'));
  const api = path.join(dir, 'api.github.com');
  const repo = path.join(api, 'repos', 'thekevinscott', 'twilightfactory');
  write(path.join(repo, 'pulls.json'), [listed(1), listed(2)]);
  write(path.join(repo, 'issues.json'), []);
  for (const number of [1, 2]) {
    write(path.join(repo, 'issues', String(number), 'comments.json'), []);
  }
  const nodes = [
    { number: 1, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
    { number: 2, mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' },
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
  headers: Record<string, string | undefined>;
}

const disables = ({ url, body }: Sent) => url.endsWith('/graphql') && String(body).includes('disablePullRequestAutoMerge');
const mergeStateReads = ({ url, body }: Sent) => url.endsWith('/graphql') && String(body).includes('query Conflicts');

/**
 * The conflicting pull request still has auto-merge turned off, and GitHub is asked for merge states only by gh's poll
 * that fills the copy: no tick sends that query as a read of its own (#3400).
 */
test.skip("A pull request's merge state comes from tf's local copy, which only gh's poll asks GitHub for", async () => {
  const { log } = await proxyRequests();
  startLoop(gitRepo(), { ...process.env, ...proxyEnv(fixture(), log), GH_TOKEN: 'gho_merge_states_store', TF_REFRESH_MS: '200' });
  const sent = () => requestLog(loopLog(log)) as Sent[];
  await expect.poll(() => sent().filter(disables).length, { timeout: 30_000 }).toBeGreaterThan(0);
  expect(
    sent()
      .filter(disables)
      .every(({ body }) => String(body).includes('PR_2')),
  ).toBe(true);
  const reads = sent().filter(mergeStateReads);
  expect(reads.length).toBeGreaterThan(0);
  expect(reads.map(({ headers }) => headers['x-tf-path'])).toEqual(reads.map(() => 'event'));
}, 60_000);

/**
 * What an open system tab costs. The review site's system tab polls the loop's /system read every 3 s, and every open
 * tab shares the one GitHub token with tf and its agents. system.html says a poll sends nothing to GitHub, and the train
 * canvas (#2213) leans on this read. Seen with five trains: 0.2 to 1.9 s an answer, once 5.8 s (#2268).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { askLoop } from '../../packages/twilight-factory/src/active-session.ts';
import { RECORDS_OPERATION, recordsFromRest } from '../pull-request-records.ts';

// The tab sends one poll every 3 s. The loop under test never refreshes or polls on its own clock (startLoop), so a
// poll's cost shows at any gap, and ten polls 200 ms apart cover what ten 3 s apart did (#3052).
const POLLS = 10;
const POLL_GAP_MS = 200;
const IDLE_MS = 5000;
// The loop is settled once the proxy has seen no request for this long.
const QUIET_MS = 1000;
// An answer the tab draws without a visible wait.
const P95_MS = 500;

const OWNER = 'thekevinscott';
const NAME = 'twilightfactory';
const REPO = `${OWNER}/${NAME}`;
const GRAPHQL = 'api.github.com/graphql';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// A pull request's head: one commit on main adding a file of its own.
const head = (cwd: string, number: number) => {
  git(cwd, 'checkout', '-q', '--detach', 'refs/remotes/origin/main');
  writeFileSync(path.join(cwd, `pr-${number}.txt`), `${number}\n`);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', `pull request #${number}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

// A train branch as tf builds it: main with each head merged in with --no-ff.
const trainBranch = (cwd: string, branch: string, heads: string[]) => {
  git(cwd, 'checkout', '-q', '--detach', 'refs/remotes/origin/main');
  for (const sha of heads) {
    git(cwd, 'merge', '-q', '--no-ff', '-m', `Train: ${sha}`, sha);
  }
  const sha = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'update-ref', `refs/remotes/origin/${branch}`, sha);
  return sha;
};

const pull = (number: number, title: string, ref: string, sha: string) => ({
  id: 100 + number,
  number,
  node_id: `PR_node${number}`,
  title,
  body: null,
  html_url: `https://github.com/${REPO}/pull/${number}`,
  draft: false,
  user: { login: 'thekevinbot' },
  head: { ref, sha },
  base: { ref: 'main' },
  labels: [],
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  closed_at: null,
  merged_at: null,
  auto_merge: null,
});

const run = (sha: string, status: string, conclusion: string | null) => ({
  total_count: 1,
  workflow_runs: [
    {
      id: Number.parseInt(sha.slice(0, 6), 16),
      status,
      conclusion,
      head_sha: sha,
      display_title: 'Train tests',
      html_url: `https://github.com/${REPO}/actions/runs/1`,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:10:00Z',
      run_started_at: '2026-12-01T00:00:00Z',
    },
  ],
});

// Open pull requests #11 to #14: #11 and #12 ride train, whose tests run, and #13 rides split-19-a, a half of failed
// train #19, whose tests failed. Every answer carries an ETag, as GitHub's do, so an unchanged REST read answers 304 and costs nothing.
// With `mainMoved`, main gains a commit after both trains were built, so #13's lone failed fix train is behind it.
const setUp = (mainMoved: boolean) => {
  const cwd = gitRepo(REPO);
  const heads = Object.fromEntries([11, 12, 13, 14].map(number => [number, head(cwd, number)]));
  const train = trainBranch(cwd, 'train', [heads[11] ?? '', heads[12] ?? '']);
  const fix = trainBranch(cwd, 'split-19-a', [heads[13] ?? '']);
  if (mainMoved) {
    git(cwd, 'checkout', '-q', 'main');
    git(cwd, 'commit', '-q', '--allow-empty', '-m', 'main moves on');
    git(cwd, 'update-ref', 'refs/remotes/origin/main', git(cwd, 'rev-parse', 'HEAD'));
  }
  git(cwd, 'checkout', '-q', 'main');
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-system-tab-'));
  let tag = 0;
  const answer = (file: string, body: unknown) => {
    const base = path.join(dir, file);
    mkdirSync(path.dirname(base), { recursive: true });
    writeFileSync(`${base}.json`, JSON.stringify(body));
    tag += 1;
    writeFileSync(`${base}.headers.json`, JSON.stringify({ etag: `"system-${tag}"` }));
  };
  const titles: Record<number, string> = { 11: 'First rider', 12: 'Second rider', 13: 'Break the tests', 14: 'Wait for the next train' };
  const repo = `api.github.com/repos/${REPO}`;
  const pulls = [
    ...Object.entries(titles).map(([number, title]) => pull(Number(number), title, `issue-${number}`, heads[Number(number)] ?? '')),
    pull(20, 'Train', 'train', train),
    pull(21, 'Split of #19, half a', 'split-19-a', fix),
  ];
  answer(`${repo}/pulls`, pulls);
  // The system tab reads them from tf's store, which this query fills (#3390).
  answer(`api.github.com/${RECORDS_OPERATION}`, recordsFromRest(REPO, pulls));
  const details = Object.fromEntries(
    [...Object.entries(titles), ['20', 'Train'], ['21', 'Split of #19, half a']].map(([number, title]) => [
      `pr${number}`,
      { number: Number(number), title, body: '', mergeable: 'MERGEABLE', closingIssuesReferences: { nodes: [] } },
    ]),
  );
  answer(`${GRAPHQL}#PullRequestDetails`, { data: { repository: details } });
  answer(`${repo}/actions/workflows/train-tests.yml/runs?head_sha=${train}`, run(train, 'in_progress', null));
  answer(`${repo}/actions/workflows/train-tests.yml/runs?head_sha=${fix}`, run(fix, 'completed', 'failure'));
  // The running train's job and progress check, which its header reads (#2574).
  answer(`${repo}/actions/runs/${Number.parseInt(train.slice(0, 6), 16)}/jobs`, {
    total_count: 1,
    jobs: [{ id: 7, name: 'Train tests', status: 'in_progress', conclusion: null, started_at: '2026-12-01T00:01:00Z', completed_at: null, steps: [] }],
  });
  answer(`${repo}/commits/${train}/check-runs`, { total_count: 0, check_runs: [] });
  return { cwd, fixture: dir };
};

// A 304 costs no rate limit: a read sent with the ETag its fixture answers with is free.
const costs = (request: { url: string; ifNoneMatch?: string }) => request.ifNoneMatch === undefined || request.url.endsWith('/graphql');

// Resolves once `requests` has not grown for QUIET_MS, so a read a poll set off after its answer still lands in the
// window it belongs to.
const quiet = async (requests: unknown[]) => {
  let seen = -1;
  while (seen !== requests.length) {
    seen = requests.length;
    await sleep(QUIET_MS);
  }
};

const tally = (requests: { url: string; body: string }[]) => {
  const counts = new Map<string, number>();
  for (const { url, body } of requests) {
    const key = url.endsWith('/graphql') ? `graphql ${/(?:query|mutation)\s+(?<name>\w+)/.exec(body)?.groups?.name}` : new URL(url).pathname;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return JSON.stringify(Object.fromEntries(counts));
};

/**
 * Runs the real loop against two trains and their riders, measures its GitHub calls over 5 s with nothing open, then
 * over ten polls of /system, as a tab sends them, each window ending once the loop has gone quiet (#3052). The tab may cost no more than the idle loop, and its p95 answer must
 * stay under 500 ms. Both are logged so the limits can be ratcheted from CI's numbers (#2268). A poll never reads
 * issues or their comments, also once main has moved past a lone failed fix train, whose culprit the view names (#2634).
 */
test.skip.each([
  { when: 'with main at the trains base', mainMoved: false },
  { when: 'once main moved past the failed fix train', mainMoved: true },
])(`an open system tab costs no GitHub calls and answers within ${P95_MS} ms $when`, { timeout: 120_000 }, async ({ mainMoved }) => {
  const { cwd, fixture } = setUp(mainMoved);
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture, log), GH_TOKEN: 'gho_system_tab' });
  process.env.XDG_RUNTIME_DIR = env.XDG_RUNTIME_DIR;
  const requests = requestLog(loopLog(log));

  // Ready once the tab shows both trains: it reads pull requests from tf's store, which fills after the loop answers
  // (#3390), and a tab's first read of each train's run is its setup, not its cost.
  await expect
    .poll(
      () =>
        askLoop(REPO, 'GET', '/system').then(
          ({ status, body }) => (status === 200 && Array.isArray(body.lanes) ? body.lanes.length : -1),
          () => -1,
        ),
      { timeout: 30_000, interval: 500 },
    )
    .toBe(2);
  await quiet(requests);
  expect(requests.length, 'the loop read the fixture through the proxy').toBeGreaterThan(0);

  const idleFrom = requests.length;
  await sleep(IDLE_MS);
  await quiet(requests);
  const idle = requests.slice(idleFrom).filter(costs);

  const pollFrom = requests.length;
  const times: number[] = [];
  const lanes: unknown[] = [];
  for (let poll = 0; poll < POLLS; poll += 1) {
    const sent = performance.now();
    const { status, body } = await askLoop(REPO, 'GET', '/system');
    const took = performance.now() - sent;
    times.push(took);
    expect(status).toBe(200);
    lanes.push(body.lanes);
    await sleep(POLL_GAP_MS);
  }
  await quiet(requests);
  const polled = requests.slice(pollFrom).filter(costs);
  const sorted = times.toSorted((a, b) => a - b);
  const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;

  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limits can be ratcheted from them.
  console.log(
    `system tab over ${IDLE_MS / 1000} s idle and ${POLLS} polls, ${requests.length} requests in all: idle ${idle.length} calls ${tally(idle)}; polling ${polled.length} calls ${tally(polled)}; answers ms ${sorted.map(Math.round).join(',')}, p95 ${Math.round(p95)}`,
  );
  expect(lanes.at(-1), 'the read shows both trains').toHaveLength(2);
  expect(
    polled.filter(({ url }) => new URL(url).pathname.includes('/issues')),
    `issue reads while polling: ${tally(polled)}`,
  ).toEqual([]);
  expect(polled.length, `calls while polling: ${tally(polled)}; idle: ${tally(idle)}`).toBeLessThanOrEqual(idle.length);
  expect(p95, `answer times in ms: ${sorted.map(Math.round).join(', ')}`).toBeLessThan(P95_MS);
});

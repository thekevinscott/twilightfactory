/**
 * How many rate-limited GitHub calls an idle tf makes per refresh. It once made about 3,600 GraphQL calls an hour on an idle repo, and the token is shared with every agent (#1377).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, test } from 'vitest';

// tf's share of the token while nothing happens (#1377): it made about 3,600 GraphQL calls an hour on an idle repo, one
// a second. An idle refresh may cost only a few calls; every unchanged REST read answers 304, which costs none.
const CALLS_PER_REFRESH = 3;

// Octokit sends at most one GraphQL query a second per token, so a refresh this long lets the queue show what a refresh
// asks for: at one second, every tf would pass.
const REFRESH_MS = 5000;
const MEASURED_MS = 3 * REFRESH_MS;

const OWNER = 'thekevinscott';
const NAME = 'twilightfactory';
const REPO = `api.github.com/repos/${OWNER}/${NAME}`;
const GRAPHQL = 'api.github.com/graphql';

// Six claimed issues, each with an agent that delivered: a worktree a commit ahead of main, pushed, and its pull request
// open, waiting on main.
const ISSUES = [11, 12, 13, 14, 15, 16];
const PULLS = ISSUES.map(issue => ({ number: issue + 10, issue }));

// Under `--ticks` the loop prints a `settled:` line once it goes quiet: every watch has answered its first poll and no
// machine runs (#3681). The window starts there rather than after a set warm-up (#3722).
const settled = (loop: ChildProcess) =>
  new Promise<void>((resolve, reject) => {
    let output = '';
    loop.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      if (/^settled: \d+ state reads$/m.test(output)) {
        resolve();
      }
    });
    loop.once('exit', code => reject(new Error(`tf's loop exited with ${code} before it settled`)));
  });

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

// Every answer carries an ETag, as GitHub's do, so only a read that changed or a GraphQL query costs.
const fixture = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-idle-'));
  let tag = 0;
  const answer = (file: string, body: unknown) => {
    const base = path.join(dir, file);
    mkdirSync(path.dirname(base), { recursive: true });
    writeFileSync(`${base}.json`, JSON.stringify(body));
    tag += 1;
    writeFileSync(`${base}.headers.json`, JSON.stringify({ etag: `"idle-${tag}"` }));
  };
  const when = '2026-12-01T00:00:00Z';
  const issue = (number: number) => ({
    id: number,
    number,
    title: `Issue ${number}`,
    body: '',
    state: 'open',
    labels: [{ name: 'claim' }],
    user: { login: 'kevin' },
    html_url: `https://github.com/${OWNER}/${NAME}/issues/${number}`,
    comments: 0,
    created_at: when,
    updated_at: when,
    closed_at: null,
  });
  const pull = ({ number, issue: closes }: (typeof PULLS)[number]) => ({
    id: 100 + number,
    number,
    node_id: `PR_${number}`,
    title: `Issue ${closes}`,
    body: `Fixes #${closes}`,
    state: 'open',
    draft: false,
    merged_at: null,
    closed_at: null,
    html_url: `https://github.com/${OWNER}/${NAME}/pull/${number}`,
    head: { ref: `issue-${closes}`, sha: `head${closes}` },
    base: { ref: 'main', sha: 'aaa' },
    auto_merge: { merge_method: 'merge' },
    labels: [],
    user: { login: 'tf' },
    created_at: when,
    updated_at: when,
  });
  answer(`${REPO}/issues`, ISSUES.map(issue));
  answer(`${REPO}/issues?labels=red`, []);
  answer(`${REPO}/issues/comments`, []);
  for (const number of [...ISSUES, ...PULLS.map(({ number: pr }) => pr)]) {
    answer(`${REPO}/issues/${number}/comments`, []);
  }
  answer(`${REPO}/pulls`, PULLS.map(pull));
  for (const { number, issue: closes } of PULLS) {
    answer(`${REPO}/pulls?head=${OWNER}:issue-${closes}`, [pull({ number, issue: closes })]);
    answer(`${REPO}/pulls/${number}`, { ...pull({ number, issue: closes }), mergeable_state: 'blocked' });
    answer(`${REPO}/commits/head${closes}`, { sha: `head${closes}`, commit: { committer: { date: when } } });
  }
  answer(`${REPO}/commits/HEAD`, { sha: 'aaa', commit: { committer: { date: when } } });
  answer(`${REPO}/actions/workflows/tests.yml`, { id: 1, name: 'Tests', path: '.github/workflows/tests.yml', state: 'active' });
  answer(`${REPO}/actions/workflows/tests.yml/runs`, {
    total_count: 1,
    workflow_runs: [
      {
        id: 7,
        status: 'completed',
        conclusion: 'success',
        created_at: '2099-01-01T00:00:00Z',
        updated_at: '2099-01-01T00:00:00Z',
        head_sha: 'aaa',
        display_title: 'Tests (plain)',
        html_url: `https://github.com/${OWNER}/${NAME}/actions/runs/7`,
      },
    ],
  });
  const closers = (number: number) =>
    PULLS.filter(({ issue: closes }) => closes === number).map(({ number: pr }) => ({
      number: pr,
      url: `https://github.com/${OWNER}/${NAME}/pull/${pr}`,
      headRefName: `issue-${number}`,
      headRefOid: `head${number}`,
      merged: false,
      closed: false,
      isDraft: false,
    }));
  for (const number of ISSUES) {
    answer(`${GRAPHQL}#IssuePullRequests?number=${number}`, {
      data: { repository: { issue: { closedByPullRequestsReferences: { nodes: closers(number) } } } },
    });
  }
  const nodes = PULLS.map(({ number, issue: closes }) => ({
    number,
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'BLOCKED',
    closingIssuesReferences: { nodes: [{ number: closes }] },
  }));
  answer(`${GRAPHQL}#Conflicts`, { data: { repository: { pullRequests: { nodes } } } });
  answer(`${GRAPHQL}#OpenPullRequestCloses`, { data: { repository: { pullRequests: { nodes } } } });
  answer(`${GRAPHQL}#PullRequestDetails`, { data: { repository: {} } });
  return dir;
};

// Each issue's worktree, a commit ahead of main and pushed, its agent complete.
const repoWithAgents = () => {
  const cwd = gitRepo();
  const git = (dir: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd: dir, stdio: 'ignore' });
  for (const number of ISSUES) {
    const branch = `issue-${number}`;
    const dir = path.join(cwd, '.worktrees', branch);
    git(cwd, 'worktree', 'add', '-q', '-b', branch, dir, 'origin/main');
    git(dir, 'commit', '-q', '--allow-empty', '-m', `fix #${number}`);
    git(dir, 'update-ref', `refs/remotes/origin/${branch}`, 'HEAD');
    mkdirSync(path.join(dir, '.state', 'agent'), { recursive: true });
    writeFileSync(path.join(dir, '.state', '.gitignore'), '*\n');
    writeFileSync(path.join(dir, '.state', 'agent', 'agent.json'), `${JSON.stringify({ state: 'complete', tries: 1 })}\n`);
  }
  return cwd;
};

// A 304 costs no rate limit: a read sent with the ETag its fixture answers with is free.
const costs = (request: { url: string; ifNoneMatch?: string }) => request.ifNoneMatch === undefined || request.url.endsWith('/graphql');

/** Runs the real loop against six claimed issues with delivered agents and open pull requests, with nothing changing. Unchanged REST reads answer 304 and cost nothing, so only fresh reads and GraphQL count. The tally is logged so the limit can be ratcheted down. */
test.skip(`an idle tf costs at most ${CALLS_PER_REFRESH} GitHub calls a refresh`, { timeout: 90_000 }, async () => {
  const cwd = repoWithAgents();
  const requests = await proxyRequests();
  const env = {
    ...process.env,
    ...proxyEnv(fixture(), requests.log),
    GH_TOKEN: 'gho_idle',
    XDG_RUNTIME_DIR: mkdtempSync(path.join(tmpdir(), 'tf-runtime-')),
    TF_REFRESH_MS: String(REFRESH_MS),
    TF_WATCH_MS: String(REFRESH_MS / 4),
    TF_POLL_MS: String(REFRESH_MS),
  };
  const loop = spawn(cli[0], [...cli.slice(1), 'run', '--ticks'], { cwd, env, stdio: ['ignore', 'pipe', 'ignore'] });
  started.push(loop);
  await settled(loop);
  const log = requestLog(requests.log);
  const from = log.length;
  await sleep(MEASURED_MS);
  const measured = log.slice(from);
  const costly = measured.filter(costs);
  const refreshes = MEASURED_MS / REFRESH_MS;
  const tally = new Map<string, number>();
  for (const { url, body } of costly) {
    const key = url.endsWith('/graphql') ? `graphql ${/(?:query|mutation)\s+(?<name>\w+)/.exec(body)?.groups?.name}` : new URL(url).pathname;
    tally.set(key, (tally.get(key) ?? 0) + 1);
  }
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limit can be ratcheted from them.
  console.log(`idle calls over ${refreshes} refreshes: ${costly.length} of ${measured.length} requests cost; ${JSON.stringify(Object.fromEntries(tally))}`);
  expect(costly.length / refreshes, `calls per idle refresh: ${JSON.stringify(Object.fromEntries(tally))}`).toBeLessThanOrEqual(CALLS_PER_REFRESH);
});

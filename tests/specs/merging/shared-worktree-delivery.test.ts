/**
 * Delivery when a pull request's agent and its issue share a worktree (#1768). Run through `tf run` on a repo whose origin
 * is a local bare repo, under a path GitHub's name still reads from, so tf's push lands where the spec can read it (#2370).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { copiedRepos } from '../../fixture-copy.ts';

const API = 'api.github.com/repos/thekevinscott/twilightfactory';

const children: ChildProcess[] = [];
afterEach(() => {
  for (const child of children.splice(0)) {
    child.kill('SIGKILL');
  }
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const write = (file: string, body: unknown) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
};

const fixture = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-shared-delivery-'));
  const answers: Record<string, unknown> = {
    [`${API}/issues.json`]: [
      {
        number: 12,
        node_id: 'I_12',
        title: 'Issue 12',
        body: '',
        html_url: 'https://github.com/thekevinscott/twilightfactory/issues/12',
        state: 'open',
        user: { login: 'kevin' },
        labels: [{ name: 'claim' }, { name: 'red' }],
        comments: 0,
        created_at: '2026-11-01T00:00:00Z',
        updated_at: '2026-11-01T00:00:00Z',
        closed_at: null,
      },
    ],
    [`${API}/pulls.json`]: [
      {
        number: 40,
        node_id: 'PR_40',
        title: 'Pull request 40',
        body: null,
        head: { ref: 'issue-12', sha: 'abc' },
        base: { ref: 'main' },
        html_url: 'https://github.com/thekevinscott/twilightfactory/pull/40',
        draft: false,
        user: { login: 'thekevinbot' },
        auto_merge: null,
        labels: [],
        created_at: '2020-01-01T00:00:00Z',
        updated_at: '2020-01-01T00:00:00Z',
      },
    ],
    [`${API}/issues/12/comments.json`]: [],
    [`${API}/issues/40/comments.json`]: [],
    [`${API}/pulls/40.json`]: { mergeable_state: 'blocked' },
    [`${API}/actions/workflows/tests.yml/runs.json`]: { total_count: 0, workflow_runs: [] },
    'api.github.com/graphql.json': { data: {} },
    'api.github.com/graphql#Conflicts.json': { data: { repository: { pullRequests: { nodes: [{ number: 40, mergeable: 'MERGEABLE' }] } } } },
  };
  for (const [file, answer] of Object.entries(answers)) {
    write(path.join(dir, file), answer);
  }
  return dir;
};

// A checkout whose origin is a bare repo at `.../github.com/thekevinscott/twilightfactory.git`, with the issue's worktree
// pushed and one commit ahead of origin.
const checkout = () => {
  const root = copiedRepos('shared-worktree-delivery:checkout', 'tf-shared-delivery-repo-', buildCheckout);
  return { cwd: path.join(root, 'checkout'), origin: path.join(root, 'github.com', 'thekevinscott', 'twilightfactory.git') };
};

const buildCheckout = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'tf-shared-delivery-template-'));
  const origin = path.join(root, 'github.com', 'thekevinscott', 'twilightfactory.git');
  const cwd = path.join(root, 'checkout');
  mkdirSync(origin, { recursive: true });
  mkdirSync(cwd);
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  git(cwd, 'init', '-q', '-b', 'main');
  git(cwd, 'remote', 'add', 'origin', origin);
  git(cwd, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(cwd, 'push', '-q', 'origin', 'main');
  git(cwd, 'fetch', '-q', 'origin');
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  git(dir, 'push', '-q', '-u', 'origin', 'issue-12');
  write(path.join(dir, 'change.txt'), 'change\n');
  git(dir, 'add', 'change.txt');
  git(dir, 'commit', '-q', '-m', 'Fix the failing spec');
  return root;
};

const conflictQueries = (log: string) =>
  (requestLog(log) as { url: string; body: unknown }[]).filter(({ url, body }) => url.endsWith('/graphql') && String(body).includes('query Conflicts')).length;

const poll = { timeout: 30_000, interval: 50 };

/**
 * The issue's machine once pushed the PR agent's commits, so the PR's machine found none and posted "The agent finished with no
 * commits". Now the issue side pushes nothing, and the PR's machine delivers its own agent's commits without a comment (#1768).
 */
test.skip("A pull request agent's finished commits are pushed by its own machine, which posts no comment", async () => {
  const { cwd, origin } = checkout();
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  write(path.join(dir, '.state/.gitignore'), '*\n');
  write(path.join(dir, '.state/agent/agent.json'), { state: 'complete', tries: 1 });
  write(path.join(dir, '.state/pr/agent.json'), { state: 'complete', tries: 1 });

  const { log } = await proxyRequests();
  const env = {
    ...process.env,
    ...proxyEnv(fixture(), log),
    GH_TOKEN: 'gho_shared_delivery',
    TF_WATCH_MS: '200',
    TF_REFRESH_MS: '200',
    XDG_RUNTIME_DIR: runtimeDir(),
  };
  children.push(spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env, stdio: 'ignore' }));
  await expect.poll(() => git(origin, 'log', '-1', '--format=%s', 'issue-12'), poll).toBe('Fix the failing spec');
  // Two more ticks, so a comment the pull request's machine would post after the push has had its chance.
  const after = conflictQueries(log);
  await expect.poll(() => conflictQueries(log), poll).toBeGreaterThan(after + 1);
  expect(
    (requestLog(log) as { method: string; url: string }[]).filter(({ method, url }) => method === 'POST' && /\/issues\/(?:12|40)\/comments/.test(url)),
  ).toEqual([]);
}, 60_000);

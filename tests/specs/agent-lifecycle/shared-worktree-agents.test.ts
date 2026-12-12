/**
 * An issue and its pull request share `.worktrees/issue-<N>`, and one agent at a time works there (#1489). tf reads the other
 * agent's state file from that worktree into each machine (#1537). Run through `tf run`, reading its journal and the
 * requests it sends; a second issue or pull request with no agent beside it shows a tick went by (#2370).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';

const API = 'api.github.com/repos/thekevinscott/twilightfactory';

const children: ChildProcess[] = [];
afterEach(() => {
  for (const child of children.splice(0)) {
    child.kill('SIGKILL');
  }
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// Each key a file under the fixture folder, each value its JSON answer.
const fixture = (answers: Record<string, unknown>) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-shared-worktree-'));
  const all = {
    [`${API}/issues.json`]: [],
    [`${API}/pulls.json`]: [],
    [`${API}/actions/workflows/tests.yml/runs.json`]: { total_count: 0, workflow_runs: [] },
    'api.github.com/graphql.json': { data: {} },
    ...answers,
  };
  for (const [file, answer] of Object.entries(all)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), JSON.stringify(answer));
  }
  return dir;
};

// A repo whose `.worktrees/issue-12` holds an agent at work, under `stateFile`.
const workingIn = (stateFile: string) => {
  const cwd = gitRepo();
  git(cwd, 'worktree', 'add', '-q', path.join('.worktrees', 'issue-12'), '-b', 'issue-12');
  const file = path.join(cwd, '.worktrees', 'issue-12', stateFile);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ state: 'working', pid: process.pid, tries: 1 }));
  return cwd;
};

// `tf run` in `cwd`, ticking every 200 ms. Returns its journal so far.
const loop = (cwd: string, fixtureDir: string, log: string) => {
  const env = {
    ...process.env,
    ...proxyEnv(fixtureDir, log),
    GH_TOKEN: 'gho_shared_worktree',
    TF_WATCH_MS: '200',
    TF_REFRESH_MS: '200',
    XDG_RUNTIME_DIR: runtimeDir(),
  };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env, stdio: ['ignore', 'pipe', 'ignore'] });
  children.push(child);
  let output = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  return () => output;
};

// Each start by the subagent's name, as the mod gives it: `issue #N` or `pr #N`.
const startsOf = (journal: string) =>
  journal
    .split('\n')
    .filter(line => line.startsWith('agent: start '))
    .map(line => {
      const { kind, number } = JSON.parse(line.slice('agent: start '.length)) as { kind: string; number: number };
      return `${kind} #${number}`;
    });

const poll = { timeout: 30_000, interval: 50 };

const pullRequest = (number: number, head: string, autoMerge: boolean) => ({
  number,
  node_id: `PR_${number}`,
  title: `Pull request ${number}`,
  body: null,
  head: { ref: head, sha: 'abc' },
  base: { ref: 'main' },
  html_url: `https://github.com/thekevinscott/twilightfactory/pull/${number}`,
  draft: false,
  user: { login: 'thekevinbot' },
  auto_merge: autoMerge ? { merge_method: 'merge' } : null,
  labels: [],
  created_at: '2020-01-01T00:00:00Z',
  updated_at: '2020-01-01T00:00:00Z',
});

// #40 on issue-12 and #41 beside it, both conflicting. #41 turns auto-merge off, which marks a tick.
const conflicted = (autoMerge: boolean) =>
  fixture({
    [`${API}/pulls.json`]: [pullRequest(40, 'issue-12', autoMerge), pullRequest(41, 'b41', true)],
    [`${API}/issues/40/comments.json`]: [],
    [`${API}/issues/41/comments.json`]: [],
    [`${API}/pulls/40.json`]: { mergeable_state: 'dirty' },
    [`${API}/pulls/41.json`]: { mergeable_state: 'dirty' },
    'api.github.com/graphql#Conflicts.json': {
      data: {
        repository: {
          pullRequests: {
            nodes: [
              { number: 40, mergeable: 'CONFLICTING' },
              { number: 41, mergeable: 'CONFLICTING' },
            ],
          },
        },
      },
    },
  });

interface Sent {
  method: string;
  url: string;
  body: unknown;
}

const disabled = (sent: Sent[], nodeId: string) =>
  sent.some(({ url, body }) => url.endsWith('/graphql') && String(body).includes('disablePullRequestAutoMerge') && String(body).includes(nodeId));

/**
 * A conflicted pull request would normally start an agent to merge `main` in. With the issue's agent working in the same worktree,
 * it only turns auto-merge off and waits.
 */
test.skip('A conflicted pull request with auto-merge on turns it off and starts no agent while its issue agent works', async () => {
  const { log } = await proxyRequests();
  const cwd = workingIn('.state/agent/agent.json');
  const journal = loop(cwd, conflicted(true), log);
  await expect.poll(() => disabled(requestLog(log) as Sent[], 'PR_40'), poll).toBe(true);
  expect(startsOf(journal())).not.toContain('pr #40');
}, 60_000);

/** With auto-merge already off, the pull request just waits for the issue's agent to finish. */
test.skip('A conflicted pull request with auto-merge off keeps it off and starts no agent while its issue agent works', async () => {
  const { log } = await proxyRequests();
  const cwd = workingIn('.state/agent/agent.json');
  const journal = loop(cwd, conflicted(false), log);
  await expect.poll(() => disabled(requestLog(log) as Sent[], 'PR_41'), poll).toBe(true);
  expect(disabled(requestLog(log) as Sent[], 'PR_40')).toBe(false);
  expect(startsOf(journal())).not.toContain('pr #40');
}, 60_000);

const issue = (number: number) => ({
  number,
  node_id: `I_${number}`,
  title: `Issue ${number}`,
  body: '',
  html_url: `https://github.com/thekevinscott/twilightfactory/issues/${number}`,
  state: 'open',
  user: { login: 'kevin' },
  labels: [{ name: 'claim' }],
  comments: 0,
  created_at: '2026-11-01T00:00:00Z',
  updated_at: '2026-11-01T00:00:00Z',
  closed_at: null,
});

/**
 * The agent implementor refuses to start beside a working agent (#1499), so the issue never writes a state file of its own, launches
 * nothing and writes nothing to GitHub. #13, claimed with no agent beside it, starts one, which marks the ticks.
 */
test.skip('A claimed issue starts no agent while its pull request agent works in the worktree', async () => {
  const { log } = await proxyRequests();
  const cwd = workingIn('.state/pr/agent.json');
  const journal = loop(
    cwd,
    fixture({
      [`${API}/issues.json`]: [issue(13), issue(12)],
      [`${API}/issues/12/comments.json`]: [],
      [`${API}/issues/13/comments.json`]: [],
    }),
    log,
  );
  await expect.poll(() => startsOf(journal()), poll).toContain('issue #13');
  expect(existsSync(path.join(cwd, '.worktrees/issue-12/.state/agent/agent.json'))).toBe(false);
  expect(startsOf(journal())).not.toContain('issue #12');
  expect((requestLog(log) as Sent[]).filter(({ method, url }) => method !== 'GET' && /\/issues\/12\b/.test(url))).toEqual([]);
}, 60_000);

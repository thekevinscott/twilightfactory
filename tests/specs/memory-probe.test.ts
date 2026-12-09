/**
 * How much memory tf's loop holds, counting the processes it spawns (#2236). The live loop reached 609 MB with one `gh event listen` child of about 18 MB per open pull request, and this box has run out of memory before.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, test } from 'vitest';
/* biome-ignore-all lint: throwaway probe */

// The loop's resident memory plus its children's, at its peak over several refreshes (#2236). Set on 2026-12-09 from a
// local run's 179 MB (loop 156 MB, 22 children 24 MB); ratchet it from the numbers CI logs.
const CEILING_MB = 250;

const REFRESH_MS = 5000;
const WARM_UP_MS = 2 * REFRESH_MS;
const MEASURED_MS = 3 * REFRESH_MS;
const SAMPLE_MS = 250;

const OWNER = 'thekevinscott';
const NAME = 'twilightfactory';
const REPO = `api.github.com/repos/${OWNER}/${NAME}`;
const GRAPHQL = 'api.github.com/graphql';

// About the live loop's 22 open pull requests, each closing a claimed issue whose agent delivered.
const ISSUES = Array.from({ length: 22 }, (_, n) => 101 + n);
const PULLS = ISSUES.map(issue => ({ number: issue + 100, issue }));

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

// A stand-in for the gh CLI on PATH: each subscription succeeds and each listener stays up, as the live loop's do.
const fakeGh = `#!/usr/bin/env bash
case "$1 $2 $3" in
  "event subscription create") echo '{"id":"sub_'"$RANDOM"'","expiresAt":"2099-01-01T00:00:00Z"}' ;;
  "event listen "*) exec tail -f /dev/null ;;
esac
`;

const ghOnPath = () => {
  const bin = mkdtempSync(path.join(tmpdir(), 'tf-memory-bin-'));
  writeFileSync(path.join(bin, 'gh'), fakeGh);
  chmodSync(path.join(bin, 'gh'), 0o755);
  return `${bin}:${process.env.PATH}`;
};

const fixture = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-memory-'));
  let tag = 0;
  const answer = (file: string, body: unknown) => {
    const base = path.join(dir, file);
    mkdirSync(path.dirname(base), { recursive: true });
    writeFileSync(`${base}.json`, JSON.stringify(body));
    tag += 1;
    writeFileSync(`${base}.headers.json`, JSON.stringify({ etag: `"memory-${tag}"` }));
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
    id: 1000 + number,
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
  for (const number of ISSUES) {
    const nodes = PULLS.filter(({ issue: closes }) => closes === number).map(({ number: pr }) => ({
      number: pr,
      url: `https://github.com/${OWNER}/${NAME}/pull/${pr}`,
      headRefName: `issue-${number}`,
      headRefOid: `head${number}`,
      merged: false,
      closed: false,
      isDraft: false,
    }));
    answer(`${GRAPHQL}#IssuePullRequests?number=${number}`, { data: { repository: { issue: { closedByPullRequestsReferences: { nodes } } } } });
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


const statusOf = (pid: number) => {
  try {
    return readFileSync(`/proc/${pid}/status`, 'utf8');
  } catch {
    return '';
  }
};
const field = (status: string, name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(status)?.[1] ?? 0);

const sample = (root: number) => {
  const parents = new Map<number, number>();
  const statuses = new Map<number, string>();
  for (const entry of readdirSync('/proc')) {
    const pid = Number(entry);
    if (!Number.isInteger(pid)) continue;
    const status = statusOf(pid);
    if (!status) continue;
    statuses.set(pid, status);
    parents.set(pid, field(status, 'PPid'));
  }
  const pids = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, ppid] of parents) {
      if (pids.has(ppid) && !pids.has(pid)) {
        pids.add(pid);
        grew = true;
      }
    }
  }
  const rs = statuses.get(root) ?? '';
  const kinds: Record<string, [number, number]> = {};
  for (const pid of pids) {
    if (pid === root) continue;
    const st = statuses.get(pid) ?? '';
    const name = (/^Name:\s+(\S+)/m.exec(st)?.[1] ?? '?') + (/^State:\s+Z/m.test(st) ? '(Z)' : '');
    const k = kinds[name] ?? [0, 0];
    k[0] += 1;
    k[1] += field(st, 'VmRSS');
    kinds[name] = k;
  }
  const kids = Object.entries(kinds).map(([n, [c, kb]]) => `${n}:${c}/${Math.round(kb / 1024)}`).join(',');
  const kidsKb = Object.values(kinds).reduce((sum, [, kb]) => sum + kb, 0);
  return { rss: field(rs, 'VmRSS') >> 10, anon: field(rs, 'RssAnon') >> 10, file: field(rs, 'RssFile') >> 10, kids: kidsKb >> 10, names: kids };
};

const probe = async (flags: string[]) => {
  const cwd = repoWithAgents();
  const requests = await proxyRequests();
  const env = {
    ...process.env,
    ...proxyEnv(fixture(), requests.log),
    PATH: ghOnPath(),
    GH_TOKEN: 'gho_memory',
    XDG_RUNTIME_DIR: runtimeDir(),
    TF_REFRESH_MS: String(REFRESH_MS),
    TF_WATCH_MS: String(REFRESH_MS / 4),
    TF_POLL_MS: String(REFRESH_MS),
  };
  const loop = spawn(cli[0], [...flags, ...cli.slice(1), 'run'], { cwd, env, stdio: 'ignore' });
  started.push(loop);
  const pid = loop.pid ?? 0;
  const samples: { t: number; rss: number; anon: number; file: number; kids: number; names: string }[] = [];
  const t0 = Date.now();
  for (let i = 0; i < 100; i += 1) {
    samples.push({ t: (Date.now() - t0) / 1000, ...sample(pid) });
    await sleep(600);
  }
  const peak = (from: number, to: number) => {
    const inside = samples.filter(({ t }) => t >= from && t < to);
    const top = inside.reduce((a, b) => (b.rss + b.kids > a.rss + a.kids ? b : a), inside[0]);
    return `${from}-${to}s peak ${top.rss + top.kids} (loop ${top.rss}=${top.anon}a+${top.file}f kids ${top.kids} ${top.names})`;
  };
  const series = samples.filter((_, n) => n % 5 === 0).map(({ t, rss, anon, file, kids }) => `${Math.round(t)}:${rss}=${anon}+${file}/${kids}`).join(' ');
  const out = `${peak(10, 25)} | ${peak(25, 45)} | ${peak(45, 61)}\n${series}`;
  return `${flags.join(' ') || 'as shipped'}: ${out}`;
};

test('memory probe #2373', { timeout: 200_000 }, async () => {
  const shipped = await probe([]);
  console.log(shipped);
  expect(shipped).toBe('');
});

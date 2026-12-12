/**
 * How much memory tf's loop holds, counting the processes it spawns (#2236). The live loop reached 609 MB with one `gh event listen` child of about 18 MB per open pull request, and this box has run out of memory before. And how much memory the process that starts each git holds, since starting one copies that process's memory map and blocks it meanwhile (#3700).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, test } from 'vitest';

// The loop's resident memory plus its children's, the median of the samples over three refreshes once it has settled
// (#2236, #2373). Set from CI's ubuntu-latest runner, which logged 165 MB (loop 130 MB, 22 children 35 MB), flat from
// its first refresh to its twelfth; ratchet it from the numbers CI logs.
const CEILING_MB = 180;

// The resident memory of whatever process starts a git, at the moment it does (#3700). Each start copies that
// process's memory map and blocks its thread meanwhile: about 0.8 ms at 76 MB and 11.8 ms at 1 GB, where the live loop
// held 640 MB (#3697). A bare Node process holds about 45 MB, so this holds each start to under a millisecond.
const STARTER_CEILING_MB = 80;

const REFRESH_MS = 5000;
const MEASURED_MS = 3 * REFRESH_MS;
const SAMPLE_MS = 250;

const OWNER = 'thekevinscott';
const NAME = 'twilightfactory';
const REPO = `api.github.com/repos/${OWNER}/${NAME}`;
const GRAPHQL = 'api.github.com/graphql';

// About the live loop's 22 open pull requests, each closing a claimed issue whose agent delivered.
const ISSUES = Array.from({ length: 22 }, (_, n) => 101 + n);
const PULLS = ISSUES.map(issue => ({ number: issue + 100, issue }));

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

// The loop and every process under it, with each one's resident set, read from /proc.
const tree = (root: number) => {
  const parents = new Map<number, number>();
  const resident = new Map<number, number>();
  for (const entry of readdirSync('/proc')) {
    const pid = Number(entry);
    if (!Number.isInteger(pid)) {
      continue;
    }
    try {
      const status = readFileSync(`/proc/${pid}/status`, 'utf8');
      parents.set(pid, Number(/^PPid:\s+(?<ppid>\d+)/m.exec(status)?.groups?.ppid));
      resident.set(pid, Number(/^VmRSS:\s+(?<kb>\d+)/m.exec(status)?.groups?.kb ?? 0));
    } catch {
      // Exited while being read.
    }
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
  const kb = (pid: number) => resident.get(pid) ?? 0;
  return { loopKb: kb(root), childrenKb: [...pids].filter(pid => pid !== root).reduce((sum, pid) => sum + kb(pid), 0), children: pids.size - 1 };
};

const mb = (kb: number) => Math.round(kb / 1024);

/** Runs the real loop against 22 claimed issues with delivered agents and open pull requests, with a gh listener per pull request as the live loop has, and samples the resident memory of the loop and every process under it (#2236). It takes the median of those samples once the loop has settled, so one sample that lands on a child forked a moment before it runs its program, still sharing the loop's pages, doesn't count them twice (#2373). The median and the peak are logged so the ceiling can be ratcheted down. The stand-in listeners hold about 1 MB each where the real gh holds about 18 MB, so the loop itself is most of what this measures. */
test(`tf's loop and its children stay under ${CEILING_MB} MB resident with ${PULLS.length} open pull requests`, { timeout: 120_000 }, async () => {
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
  const loop = spawn(cli[0], [...cli.slice(1), 'run', '--ticks'], { cwd, env, stdio: ['ignore', 'pipe', 'ignore'] });
  started.push(loop);
  const pid = loop.pid ?? 0;
  await settled(loop);
  const samples: ReturnType<typeof tree>[] = [];
  for (let waited = 0; waited < MEASURED_MS; waited += SAMPLE_MS) {
    samples.push(tree(pid));
    await sleep(SAMPLE_MS);
  }
  samples.sort((a, b) => a.loopKb + a.childrenKb - (b.loopKb + b.childrenKb));
  const median = samples[Math.floor(samples.length / 2)] ?? { loopKb: 0, childrenKb: 0, children: 0 };
  const peak = samples.at(-1) ?? median;
  const total = mb(median.loopKb + median.childrenKb);
  const numbers = `loop ${mb(median.loopKb)} MB + ${median.children} children ${mb(median.childrenKb)} MB = ${total} MB (ceiling ${CEILING_MB} MB)`;
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the ceiling can be ratcheted from them.
  console.log(`median resident memory over ${MEASURED_MS / REFRESH_MS} refreshes: ${numbers}; peak ${mb(peak.loopKb + peak.childrenKb)} MB`);
  expect(total, numbers).toBeLessThanOrEqual(CEILING_MB);
});

// A git on PATH that logs the resident memory of the process that started it, then runs the real git.
const gitOnPath = (pathEnv: string, log: string) => {
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = mkdtempSync(path.join(tmpdir(), 'tf-git-bin-'));
  writeFileSync(
    path.join(bin, 'git'),
    `#!/bin/sh\nawk '/^VmRSS:/ { print $2 }' /proc/$PPID/status >> ${JSON.stringify(log)} 2>/dev/null\nexec ${JSON.stringify(real)} "$@"\n`,
  );
  chmodSync(path.join(bin, 'git'), 0o755);
  return `${bin}:${pathEnv}`;
};

/** Runs the real loop against the same 22 claimed issues and open pull requests, with a git on PATH that logs the resident memory of the process that started it, and checks every git the loop starts comes from a process under 80 MB (#3700). Starting a process copies its parent's memory map and blocks the parent meanwhile, about 12 ms per git when the live loop held 1 GB, so most of a profiled minute went to starting git (#3697). Wherever tf starts git from, the loop must not pay that per read. The count and the largest starter are logged. */
test(`every git tf's loop starts comes from a process under ${STARTER_CEILING_MB} MB resident`, { timeout: 120_000 }, async () => {
  const cwd = repoWithAgents();
  const requests = await proxyRequests();
  const log = path.join(mkdtempSync(path.join(tmpdir(), 'tf-git-starts-')), 'starters');
  writeFileSync(log, '');
  const env = {
    ...process.env,
    ...proxyEnv(fixture(), requests.log),
    PATH: gitOnPath(ghOnPath(), log),
    GH_TOKEN: 'gho_memory',
    XDG_RUNTIME_DIR: runtimeDir(),
    TF_REFRESH_MS: String(REFRESH_MS),
    TF_WATCH_MS: String(REFRESH_MS / 4),
    TF_POLL_MS: String(REFRESH_MS),
  };
  const loop = spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env, stdio: 'ignore' });
  started.push(loop);
  await sleep(WARM_UP_MS + MEASURED_MS);
  const starters = readFileSync(log, 'utf8').split('\n').filter(Boolean).map(Number);
  const largest = mb(Math.max(0, ...starters));
  const numbers = `${starters.length} git starts, largest starter ${largest} MB (ceiling ${STARTER_CEILING_MB} MB)`;
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the ceiling can be ratcheted from them.
  console.log(numbers);
  expect(starters.length, numbers).toBeGreaterThan(0);
  expect(largest, numbers).toBeLessThanOrEqual(STARTER_CEILING_MB);
});

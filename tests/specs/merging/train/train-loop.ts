// biome-ignore-all lint/style/noExcessiveLinesPerFile: at the limit before #3669's shared loop; split it in its own change.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { onTestFinished } from 'vitest';
import { listedRecords, RECORDS_OPERATION } from '../../../pull-request-records.ts';

// Specs of the train drive `tf run` against a bare origin on disk and a fixture folder they build and rewrite (#2370).

export const repo = 'thekevinscott/twilightfactory';
const HOUR_MS = String(60 * 60 * 1000);
// Older than every run, so a run counts as newer than the push of the head it tested.
export const PUSHED_AT = '2026-12-01T00:00:00Z';

const gitIn = (cwd: string, env: NodeJS.ProcessEnv, args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

export const git = (cwd: string, ...args: string[]) => gitIn(cwd, process.env, args);

// Dated in the past, so tf's rebuild of the branch can't produce the same commits.
const PAST = { ...process.env, GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' };

export const commit = (cwd: string, file: string) => {
  writeFileSync(path.join(cwd, file), `${file}\n`);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', file);
  return git(cwd, 'rev-parse', 'HEAD');
};

export const branchHead = (cwd: string, branch: string) => {
  try {
    return git(cwd, 'rev-parse', '-q', '--verify', `refs/heads/${branch}`);
  } catch {
    return '';
  }
};

export const contains = (cwd: string, ancestor: string, ref: string) => {
  try {
    git(cwd, 'merge-base', '--is-ancestor', ancestor, ref);
    return true;
  } catch {
    return false;
  }
};

const FIX_TRAINS = /^(?:train-\d+|split-\d+-(?:\d+-)?[ab]+|fork-\d+|culprit-\d+|train-fix-\d+)$/gm;
export const fixTrains = (origin: string) => git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/').match(FIX_TRAINS)?.toSorted() ?? [];

// Pushes a pull request's head as GitHub keeps it, and as its branch for an agent's worktree.
export const pushPull = (author: string, number: number, head: string) => {
  git(author, 'push', '-q', '--force', 'origin', `${head}:refs/pull/${number}/head`, `${head}:refs/heads/issue-${number}`);
};

// A train or fix train as tf builds one: main with a --no-ff merge of each head, pushed to `branch`. Returns its head.
export const buildBranch = (author: string, branch: string, pulls: number[], heads: Record<number, string>, from = 'main') => {
  git(author, 'checkout', '-q', '--detach', from);
  for (const number of pulls) {
    const message = branch === 'train' ? `Train: pull request #${number} from issue-${number}` : `Fix train: pull request #${number}`;
    gitIn(author, PAST, ['merge', '-q', '--no-ff', '-m', message, heads[number] ?? '']);
  }
  const head = git(author, 'rev-parse', 'HEAD');
  git(author, 'push', '-q', '--force', 'origin', `HEAD:refs/heads/${branch}`);
  git(author, 'checkout', '-q', 'main');
  return head;
};

// A commit lands on origin's main, as when a train lands.
export const landOnMain = (author: string, file = 'later.txt') => {
  git(author, 'checkout', '-q', 'main');
  const head = commit(author, file);
  git(author, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  return head;
};

// A checkout a shared loop already runs in, brought to origin as a fresh clone would be: tf's worktrees, branches and
// files from the last test go (#3669).
const resetCheckout = (checkout: string) => {
  git(checkout, 'fetch', '-q', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*');
  git(checkout, 'checkout', '-q', '-f', '-B', 'main', 'origin/main');
  git(checkout, 'clean', '-qffdx');
  git(checkout, 'worktree', 'prune');
  for (const branch of git(checkout, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n')) {
    if (branch !== 'main') {
      git(checkout, 'branch', '-q', '-D', branch);
    }
  }
};

// origin's path ends in github.com/<repo>.git, so tf reads its repo from the remote as it does from GitHub's. In `root`
// when given, rebuilt there, as for a loop shared by a file's tests.
export const repos = (pulls: number[], merge = 'train', root = mkdtempSync(path.join(tmpdir(), 'tf-train-'))) => {
  const origin = path.join(root, 'github.com', `${repo}.git`);
  const author = path.join(root, 'author');
  rmSync(origin, { recursive: true, force: true });
  rmSync(author, { recursive: true, force: true });
  mkdirSync(origin, { recursive: true });
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  mkdirSync(author);
  git(author, 'init', '-q', '-b', 'main');
  git(author, 'remote', 'add', 'origin', origin);
  const main = commit(author, 'base.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  const heads: Record<number, string> = {};
  for (const number of pulls) {
    git(author, 'checkout', '-q', '-B', `issue-${number}`, main);
    heads[number] = commit(author, `pull-${number}.txt`);
    pushPull(author, number, heads[number]);
  }
  git(author, 'checkout', '-q', 'main');
  const checkout = path.join(root, 'checkout');
  if (existsSync(checkout)) {
    resetCheckout(checkout);
  } else {
    git(root, 'clone', '-q', origin, checkout);
    git(checkout, 'config', 'commit.gpgsign', 'false');
  }
  writeFileSync(path.join(checkout, '.twilightfactory.toml'), `merge = "${merge}"\n`);
  return { root, origin, author, checkout, main, heads };
};

export interface Listed {
  number: number;
  ref: string;
  sha: string;
  autoMerge?: boolean;
  conflicting?: boolean;
}

export const listed = ({ number, ref, sha, autoMerge = false }: Listed) => ({
  number,
  node_id: `PR_${number}`,
  draft: false,
  state: 'open',
  title: ref,
  user: { login: 'thekevinbot' },
  body: '',
  merged_at: null,
  updated_at: PUSHED_AT,
  head: { ref, sha },
  base: { ref: 'main' },
  html_url: `https://github.com/${repo}/pull/${number}`,
  auto_merge: autoMerge ? { merge_method: 'merge' } : null,
  labels: [],
});

export const feeder = (number: number, sha: string): Listed => ({ number, ref: `issue-${number}`, sha });

// A completed or waiting train-tests run on `sha`.
export const trainRun = (id: number, sha: string, conclusion: string | null, status = 'completed', updated = '2026-12-02T00:10:00Z') => ({
  id,
  status,
  conclusion,
  created_at: '2026-12-02T00:00:00Z',
  run_started_at: '2026-12-02T00:00:00Z',
  updated_at: updated,
  head_sha: sha,
  head_branch: 'train',
  display_title: 'Train tests',
  path: '.github/workflows/train-tests.yml',
  html_url: `https://github.com/${repo}/actions/runs/${id}`,
});

// Main's ruleset already requires the train's check, so tf writes no ruleset.
export const RULESET_IN_PLACE = {
  id: 1,
  name: 'main',
  target: 'branch',
  source_type: 'Repository',
  enforcement: 'active',
  conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
  rules: [
    { type: 'pull_request', parameters: { allowed_merge_methods: ['merge'] } },
    { type: 'required_status_checks', parameters: { strict_required_status_checks_policy: false, required_status_checks: [{ context: 'Train tests' }] } },
  ],
};

const mergeState = ({ number, conflicting }: Listed) =>
  conflicting ? { number, mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' } : { number, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' };

export const github = (pulls: Listed[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-train-github-'));
  const write = (file: string, body: unknown) => {
    const at = path.join(dir, 'api.github.com', 'repos', repo, file);
    mkdirSync(path.dirname(at), { recursive: true });
    writeFileSync(at, JSON.stringify(body));
  };
  const listPulls = (open: Listed[]) => {
    write('pulls?state=open.json', open.map(listed));
    write(`../../../${RECORDS_OPERATION}.json`, listedRecords(dir, repo, open));
    write('../../../graphql#Conflicts.json', { data: { repository: { pullRequests: { nodes: open.map(mergeState) } } } });
    for (const pull of open) {
      write(`pulls/${pull.number}.json`, listed(pull));
      write(`commits/${pull.sha}.json`, { sha: pull.sha, commit: { message: pull.ref, committer: { date: PUSHED_AT }, author: { date: PUSHED_AT } } });
      write(`issues/${pull.number}/comments.json`, []);
    }
  };
  write('rulesets.json', [{ id: RULESET_IN_PLACE.id, name: RULESET_IN_PLACE.name }]);
  write(`rulesets/${RULESET_IN_PLACE.id}.json`, RULESET_IN_PLACE);
  write('../twilightfactory.json', {});
  write('pulls?state=all.json', []);
  write('pulls.json', listed({ number: 50, ref: 'train', sha: '' }));
  write('actions/workflows/train-tests.yml/runs.json', { total_count: 0, workflow_runs: [] });
  write('actions/workflows/tests.yml/runs.json', { total_count: 0, workflow_runs: [] });
  write('issues.json', []);
  write('issues/comments.json', []);
  const mainHead = (sha: string) => {
    for (const ref of ['HEAD', 'main']) {
      write(`commits/${ref}.json`, { sha, commit: { message: 'main', committer: { date: PUSHED_AT }, author: { date: PUSHED_AT } } });
    }
  };
  write('commits/HEAD.json', { sha: 'HEAD', commit: { message: 'main', committer: { date: PUSHED_AT }, author: { date: PUSHED_AT } } });
  write('commits/main.json', { sha: 'main', commit: { message: 'main', committer: { date: PUSHED_AT }, author: { date: PUSHED_AT } } });
  write('../../../graphql.json', { data: {} });
  listPulls(pulls);
  return {
    dir,
    write,
    // The open list is polled, so a new one makes the loop tick.
    listPulls,
    // GitHub's answer for main's head, once a spec lands a commit while the loop runs.
    mainHead,
    // tf's comment on the pull request, as posted from its agent's comment.md.
    tfComment: (number: number, createdAt: string) =>
      write(`issues/${number}/comments.json`, [
        { id: 700, body: 'Only flaky specs failed.\n\n<!-- tf:agent-comment -->', created_at: createdAt, user: { login: 'thekevinbot', type: 'User' } },
      ]),
    // Run `id` failed one job. Its annotation, which says why, is in tf's copy of the run (#3394).
    failedJob: (id: number) => {
      write(`actions/runs/${id}/jobs.json`, {
        total_count: 1,
        jobs: [{ id: 70, name: 'test (1)', status: 'completed', conclusion: 'failure', steps: [{ name: 'Run tests', conclusion: 'failure' }] }],
      });
    },
    runs: (sha: string, ...runs: ReturnType<typeof trainRun>[]) =>
      write(`actions/workflows/train-tests.yml/runs?head_sha=${sha}.json`, { total_count: runs.length, workflow_runs: runs }),
    read: (file: string) => JSON.parse(readFileSync(path.join(dir, 'api.github.com', 'repos', repo, file), 'utf8')) as unknown,
  };
};

export interface Sent {
  method: string;
  url: string;
  body: string;
}

const json = (body: string) => {
  try {
    return JSON.parse(body) as Record<string, unknown>;
  } catch {
    return {};
  }
};

export const bodyOf = (request: Sent) => json(request.body);

export const pathOf = ({ url }: Sent) => new URL(url).pathname.replace(`/repos/${repo}`, '');

// A GraphQL mutation by the field it calls, such as enablePullRequestAutoMerge.
export const mutation = (request: Sent, field: string) =>
  pathOf(request) === '/graphql' && String(bodyOf(request).query ?? '').includes(field) ? (bodyOf(request).variables as Record<string, unknown>) : undefined;

// `tf run --ticks` in `checkout`. With `mod` on, it answers each agent start as the Claude Code mod would, so the loop
// counts the agent as running. Each `from` reads only what the loop printed since that offset.
export const spawnLoop = (checkout: string, env: NodeJS.ProcessEnv, mod: () => boolean) => {
  const child = spawn(cli[0], [...cli.slice(1), 'run', '--ticks'], { cwd: checkout, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  let answered = 0;
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
    const complete = output.slice(0, output.lastIndexOf('\n') + 1);
    const text = complete.slice(answered);
    answered = complete.length;
    if (!mod()) {
      return;
    }
    for (const [, request] of text.matchAll(/^agent: start (?<request>.*)$/gm)) {
      const { stateFile } = JSON.parse(request ?? '{}') as { stateFile: string };
      const state = (() => {
        try {
          return JSON.parse(readFileSync(stateFile, 'utf8')) as object;
        } catch {
          return {};
        }
      })();
      writeFileSync(stateFile, `${JSON.stringify({ ...state, state: 'working', pid: process.pid })}\n`);
    }
  });
  return { child, printed: () => output.length, from: (offset: number) => () => output.slice(offset) };
};

// What a spec reads of a running loop: what it printed and sent, its agent starts and ticks, and its prompts.
export const loopView = (checkout: string, env: NodeJS.ProcessEnv, log: string, output: () => string) => ({
  env,
  output,
  sent: () => requestLog(log) as Sent[],
  starts: (number: number) => [...output().matchAll(/^agent: start (?<request>.*)$/gm)].filter(([, request]) => json(request ?? '').number === number).length,
  // How many ticks of the train have finished so far, from the loop's own tick lines (#2757).
  ticks: () => output().match(/^tick: train \d+$/gm)?.length ?? 0,
  prompt: async (number: number) =>
    (await promisify(execFile)(cli[0], [...cli.slice(1), 'prompt', 'pr', String(number)], { cwd: checkout, env, encoding: 'utf8' })).stdout,
});

export const loopEnv = (fixture: string, log: string, refresh: number, runtime: string) => ({
  ...process.env,
  ...proxyEnv(fixture, log),
  GH_TOKEN: 'gho_train',
  XDG_RUNTIME_DIR: runtime,
  TF_WATCH_MS: '500',
  TF_REFRESH_MS: String(refresh),
  TF_POLL_MS: HOUR_MS,
});

// `refresh` is how often the loop ticks without a change on GitHub; the open list is polled every half second.
// With `mod`, the spec answers each agent start as the Claude Code mod would, so the loop counts the agent as running.
export const runLoop = async (checkout: string, fixture: string, { refresh = 2000, mod = false, runtime = runtimeDir() } = {}) => {
  const requests = await proxyRequests();
  const env = loopEnv(fixture, requests.log, refresh, runtime);
  const { child, from } = spawnLoop(checkout, env, () => mod);
  onTestFinished(() => {
    child.kill('SIGKILL');
  });
  return loopView(checkout, env, requests.log, from(0));
};

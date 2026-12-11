import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';

// What the train specs share (#2376, #2379): a repo whose origin is a local bare repo, trains pushed to it as tf pushes
// them, and a fixture folder of GitHub's answers built for the heads a spec makes. Nothing here imports tf's code.

export const repo = 'thekevinscott/twilightfactory';
export const env = { GH_TOKEN: 'gho_trains', TF_POLL_MS: '50', TF_REFRESH_MS: '200' };
export const TRAIN_PR = 40;

export const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();

export const branch = (origin: string, name: string) => {
  try {
    return git(origin, 'rev-parse', '--verify', '-q', `refs/heads/${name}`);
  } catch {
    return '';
  }
};

export const contains = (origin: string, ancestor: string, descendant: string) => {
  try {
    git(origin, 'merge-base', '--is-ancestor', ancestor, descendant);
    return true;
  } catch {
    return false;
  }
};

// Resolves once `name` is on origin, and `until` holds for its head when given, as after a rebuild.
export const pushed = (origin: string, name: string, until: (head: string) => boolean = () => true) =>
  vi.waitFor(
    () => {
      const head = branch(origin, name);
      if (head === '' || !until(head)) {
        throw new Error(head === '' ? `no ${name} on origin` : `${name} on origin is still ${head}`);
      }
      return head;
    },
    { timeout: 15_000, interval: 100 },
  );

// Every train branch on origin but `train`, by name: `train-<N>`, `split-*`, `fork-*`, `culprit-*` and the old
// `train-fix-*` (#2580).
export const otherTrains = (origin: string) =>
  git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/train-*', 'refs/heads/split-*', 'refs/heads/fork-*', 'refs/heads/culprit-*')
    .split('\n')
    .filter(Boolean);

// One commit on `base` that writes `file`, pushed to `ref` on origin. Returns its sha.
export const commitOn = (cwd: string, base: string, ref: string, file: string, text: string) => {
  git(cwd, 'checkout', '-q', '--detach', base);
  writeFileSync(path.join(cwd, file), text);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', `edit ${file} for ${ref}`);
  git(cwd, 'push', '-q', '--force', 'origin', `HEAD:${ref}`);
  const sha = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'checkout', '-q', 'main');
  return sha;
};

// tf's checkout with merge = "train" on main, and per pull request one commit past main at refs/pull/<n>/head on
// origin, as GitHub keeps them. A pull request in `clash` writes the same file as the others there, so they conflict.
export const trainRepo = (pulls: number[], { clash = [] }: { clash?: number[] } = {}) => {
  const { cwd, origin } = originRepo(repo);
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), 'merge = "train"\n');
  git(cwd, 'add', '.twilightfactory.toml');
  git(cwd, 'commit', '-q', '-m', 'trains');
  git(cwd, 'push', '-q', 'origin', 'HEAD:main');
  const main = git(cwd, 'rev-parse', 'HEAD');
  const heads = new Map<number, string>();
  for (const pull of pulls) {
    const file = clash.includes(pull) ? 'clash.txt' : `pr-${pull}.txt`;
    heads.set(pull, commitOn(cwd, main, `refs/pull/${pull}/head`, file, `${pull}\n`));
  }
  return { cwd, origin, main, heads };
};

// A new commit on main, pushed to origin, as another train landing leaves it. `file` defaults to one of its own.
export const moveMain = (cwd: string, file = `main-${Date.now()}.txt`, text = 'main\n') => {
  git(cwd, 'fetch', '-q', 'origin', 'main');
  const sha = commitOn(cwd, 'origin/main', 'refs/heads/main', file, text);
  git(cwd, 'fetch', '-q', 'origin', 'main');
  return sha;
};

// A train already built and pushed to `name`, as tf builds one: main with each head merged in, --no-ff.
export const pushTrain = (cwd: string, main: string, heads: Map<number, string>, name = 'train') => {
  git(cwd, 'checkout', '-q', '--detach', main);
  for (const [pull, head] of heads) {
    git(cwd, 'merge', '-q', '--no-ff', '-m', `Train: pull request #${pull} from issue-${pull}`, head);
  }
  git(cwd, 'push', '-q', '--force', 'origin', `HEAD:refs/heads/${name}`);
  const train = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'checkout', '-q', 'main');
  return train;
};

export const listed = (number: number, ref: string, sha: string, autoMerge = false) => ({
  number,
  node_id: `PR_${number}`,
  title: ref === 'train' ? 'Train' : `Pull request ${number}`,
  body: null,
  html_url: `https://github.com/${repo}/pull/${number}`,
  state: 'open',
  draft: false,
  user: { login: 'thekevinbot' },
  head: { ref, sha },
  base: { ref: 'main' },
  labels: [],
  auto_merge: autoMerge ? { merge_method: 'merge' } : null,
  created_at: '2099-01-01T00:00:00Z',
  updated_at: '2099-01-01T00:00:00Z',
  closed_at: null,
  merged_at: null,
});

// A "Train tests" run on one head, as GitHub lists it.
export interface RunOn {
  status: 'queued' | 'in_progress' | 'completed';
  conclusion?: 'success' | 'failure' | 'cancelled' | null;
  at?: string;
  id?: number;
  branch?: string;
}

export interface FixtureOptions {
  // The head of `train`, whose pull request #40 is then open with auto-merge on.
  train?: string;
  // When the train's run failed: shorthand for a failed run on `train` in `runs`.
  failed?: string;
  // Whether the train pull request has auto-merge on.
  autoMerge?: boolean;
  // The train pull request's body, as tf wrote it.
  trainBody?: string;
  // Open fix-train pull requests, each from `branch` at `sha`.
  fixTrains?: { number: number; branch: string; sha: string }[];
  // The "Train tests" run on each head sha.
  runs?: Record<string, RunOn>;
  // Pull requests GitHub marks as conflicting with main.
  conflicting?: number[];
  // Pull requests left out of the open list, as once they close.
  closed?: number[];
  // Files under api.github.com that add to or replace the ones above, such as `repos/<repo>/pulls?state=open.500.json`.
  files?: Record<string, unknown>;
}

const runJson = (sha: string, { status, conclusion = null, at = '2099-01-01T01:00:00Z', id = 7, branch: head = 'train' }: RunOn) => ({
  id,
  status,
  conclusion: status === 'completed' ? conclusion : null,
  head_sha: sha,
  head_branch: head,
  display_title: 'Train',
  html_url: `https://github.com/${repo}/actions/runs/${id}`,
  created_at: at,
  run_started_at: at,
  updated_at: at,
});

// A fixture folder of the spec's own, since the heads it lists are made fresh. Main's ruleset is already set up for
// trains, so tf reads it and writes nothing (#1877). A POST to /pulls answers as GitHub does, with the new pull request.
export const fixture = (heads: Map<number, string>, options: FixtureOptions = {}) => {
  const { train, failed, autoMerge = true, trainBody = '', fixTrains = [], conflicting = [], closed = [], files: extra = {} } = options;
  const pulls = [...heads].filter(([number]) => !closed.includes(number)).map(([number, sha]) => listed(number, `issue-${number}`, sha));
  if (train !== undefined) {
    pulls.push(listed(TRAIN_PR, 'train', train, autoMerge));
  }
  for (const fix of fixTrains) {
    pulls.push(listed(fix.number, fix.branch, fix.sha, true));
  }
  const runs: Record<string, RunOn> = { ...options.runs };
  if (train !== undefined && failed !== undefined) {
    runs[train] = { status: 'completed', conclusion: 'failure', at: failed };
  }
  const at = `repos/${repo}`;
  const files: Record<string, unknown> = {
    [`${at}/rulesets.json`]: [{ id: 1, name: 'main' }],
    [`${at}/rulesets/1.json`]: {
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
    },
    [`${at}/pulls?state=open.json`]: pulls,
    [`${at}/pulls?state=all.json`]: pulls,
    [`${at}/pulls.json`]: { number: 41, node_id: 'PR_41', html_url: `https://github.com/${repo}/pull/41`, draft: false },
    [`${at}/pulls/${TRAIN_PR}.json`]: { number: TRAIN_PR, title: 'Train', html_url: `https://github.com/${repo}/pull/${TRAIN_PR}`, body: trainBody },
    [`${at}/actions/workflows/train-tests.yml/runs.json`]: { total_count: 0, workflow_runs: [] },
    // No open red issue, so no pull request is the fixer's (#2465).
    [`${at}/issues?labels=red&state=open&per_page=100.json`]: [],
    'graphql#Conflicts.json': {
      data: {
        repository: {
          pullRequests: {
            nodes: pulls.map(({ number }) =>
              conflicting.includes(number)
                ? { number, mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }
                : { number, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
            ),
          },
        },
      },
    },
    'graphql#OpenPullRequestCloses.json': {
      data: { repository: { pullRequests: { nodes: pulls.map(({ number }) => ({ number, closingIssuesReferences: { nodes: [] } })) } } },
    },
    'graphql.json': { data: {} },
    ...Object.fromEntries(pulls.map(({ number }) => [`${at}/issues/${number}/comments.json`, []])),
    ...Object.fromEntries(
      fixTrains.map(({ number, branch: ref }) => [
        `${at}/pulls/${number}.json`,
        { number, title: ref, html_url: `https://github.com/${repo}/pull/${number}`, body: '' },
      ]),
    ),
  };
  for (const [sha, run] of Object.entries(runs)) {
    files[`${at}/actions/workflows/train-tests.yml/runs?head_sha=${sha}.json`] = { total_count: 1, workflow_runs: [runJson(sha, run)] };
  }
  Object.assign(files, extra);
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-trains-fixture-'));
  for (const [file, body] of Object.entries(files)) {
    const target = path.join(dir, 'api.github.com', file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(body));
  }
  return dir;
};

// The pull requests tf opened, from the spec's request log.
export const opened = (log: string) =>
  requestLog(log)
    .filter(({ method, url }) => method === 'POST' && new URL(url).pathname === `/repos/${repo}/pulls`)
    .map(({ body }) => JSON.parse(body) as { head: string; base: string; body?: string });

// The numbers of the pull requests tf closed, from the spec's request log.
export const closedPulls = (log: string) =>
  requestLog(log)
    .filter(({ method, url, body }) => method === 'PATCH' && /\/pulls\/\d+$/.test(new URL(url).pathname) && body.includes('"closed"'))
    .map(({ url }) => Number(new URL(url).pathname.split('/').at(-1)));

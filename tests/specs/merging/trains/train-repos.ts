// The repo, origin and GitHub fixture the train specs share (#2376, #2401): a checkout whose origin is a local bare
// repo, pull request heads pushed there as GitHub keeps them, and a fixture folder built fresh for those heads.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';

export const repo = 'thekevinscott/twilightfactory';
export const env = { GH_TOKEN: 'gho_trains', TF_POLL_MS: '50', TF_REFRESH_MS: '200' };
export const TRAIN_PR = 40;

export const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();

export const branchHead = (origin: string, name: string) => {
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

export const pushed = (origin: string, name: string) =>
  vi.waitFor(
    () => {
      const head = branchHead(origin, name);
      if (head === '') {
        throw new Error(`no ${name} on origin`);
      }
      return head;
    },
    { timeout: 15_000, interval: 100 },
  );

// tf's checkout with merge = "train" on main, and per pull request one commit past main at refs/pull/<n>/head on
// origin, as GitHub keeps them.
export const trainRepo = (pulls: number[]) => {
  const { cwd, origin } = originRepo(repo);
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), 'merge = "train"\n');
  git(cwd, 'add', '.twilightfactory.toml');
  git(cwd, 'commit', '-q', '-m', 'trains');
  git(cwd, 'push', '-q', 'origin', 'HEAD:main');
  const main = git(cwd, 'rev-parse', 'HEAD');
  const heads = new Map<number, string>();
  for (const pull of pulls) {
    git(cwd, 'checkout', '-q', '--detach', main);
    writeFileSync(path.join(cwd, `pr-${pull}.txt`), `${pull}\n`);
    git(cwd, 'add', `pr-${pull}.txt`);
    git(cwd, 'commit', '-q', '-m', `pull request ${pull}`);
    git(cwd, 'push', '-q', 'origin', `HEAD:refs/pull/${pull}/head`);
    heads.set(pull, git(cwd, 'rev-parse', 'HEAD'));
  }
  git(cwd, 'checkout', '-q', 'main');
  return { cwd, origin, main, heads };
};

// A train already built and pushed, as tf builds one: main with each head merged in, --no-ff.
export const pushTrain = (cwd: string, main: string, heads: Map<number, string>) => {
  git(cwd, 'checkout', '-q', '--detach', main);
  for (const [pull, head] of heads) {
    git(cwd, 'merge', '-q', '--no-ff', '-m', `Train: pull request #${pull} from issue-${pull}`, head);
  }
  git(cwd, 'push', '-q', 'origin', 'HEAD:refs/heads/train');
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

export interface FixTrain {
  number: number;
  branch: string;
  sha: string;
}

export const failedRun = (id: number, sha: string, at: string) => ({
  total_count: 1,
  workflow_runs: [
    {
      id,
      status: 'completed',
      conclusion: 'failure',
      head_sha: sha,
      display_title: 'Train',
      html_url: `https://github.com/${repo}/actions/runs/${id}`,
      created_at: at,
      run_started_at: at,
      updated_at: at,
    },
  ],
});

// A fix train already built and pushed to `name`, as tf builds one: main with each pull request's head merged in, --no-ff.
export const pushFixTrain = (cwd: string, main: string, heads: Map<number, string>, pulls: number[], name: string) => {
  git(cwd, 'checkout', '-q', '--detach', main);
  for (const pull of pulls) {
    git(cwd, 'merge', '-q', '--no-ff', '-m', `Fix train: pull request #${pull}`, heads.get(pull) ?? '');
  }
  git(cwd, 'push', '-q', 'origin', `HEAD:refs/heads/${name}`);
  const sha = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'checkout', '-q', 'main');
  return { branch: name, sha };
};

// Which of the pull requests' heads a branch on origin has merged in.
export const members = (origin: string, ref: string, heads: Map<number, string>) =>
  [...heads].filter(([, head]) => contains(origin, head, ref)).map(([pull]) => pull);

// A fixture folder of the spec's own, since the heads it lists are made fresh. Main's ruleset is already set up for
// trains, so tf reads it and writes nothing (#1877). A POST to /pulls answers as GitHub does, with the new pull request.
// Each of `fixTrains` is an open fix train pull request whose run on its head failed. `extra` adds files of a spec's own.
export const fixture = (
  heads: Map<number, string>,
  { train, failed, fixTrains = [], extra = {} }: { train?: string; failed?: string; fixTrains?: FixTrain[]; extra?: Record<string, unknown> } = {},
) => {
  const pulls = [...heads].map(([number, sha]) => listed(number, `issue-${number}`, sha));
  if (train !== undefined) {
    pulls.push(listed(TRAIN_PR, 'train', train, true));
  }
  for (const { number, branch, sha } of fixTrains) {
    pulls.push(listed(number, branch, sha, true));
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
        { type: 'required_status_checks', parameters: { strict_required_status_checks_policy: true, required_status_checks: [{ context: 'Train tests' }] } },
      ],
    },
    [`${at}/pulls?state=open.json`]: pulls,
    [`${at}/pulls?state=all.json`]: pulls,
    [`${at}/pulls.json`]: { number: 41, node_id: 'PR_41', html_url: `https://github.com/${repo}/pull/41`, draft: false },
    [`${at}/pulls/${TRAIN_PR}.json`]: { number: TRAIN_PR, title: 'Train', html_url: `https://github.com/${repo}/pull/${TRAIN_PR}`, body: '' },
    [`${at}/actions/workflows/train-tests.yml/runs.json`]: { total_count: 0, workflow_runs: [] },
    // No open red issue, so no pull request is the fixer's (#2465).
    [`${at}/issues?labels=red&state=open&per_page=100.json`]: [],
    'graphql#Conflicts.json': {
      data: { repository: { pullRequests: { nodes: pulls.map(({ number }) => ({ number, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' })) } } },
    },
    'graphql#OpenPullRequestCloses.json': {
      data: { repository: { pullRequests: { nodes: pulls.map(({ number }) => ({ number, closingIssuesReferences: { nodes: [] } })) } } },
    },
    'graphql.json': { data: {} },
    ...Object.fromEntries(pulls.map(({ number }) => [`${at}/issues/${number}/comments.json`, []])),
  };
  if (train !== undefined && failed !== undefined) {
    files[`${at}/actions/workflows/train-tests.yml/runs?head_sha=${train}.json`] = failedRun(7, train, failed);
  }
  for (const { number, sha } of fixTrains) {
    files[`${at}/actions/workflows/train-tests.yml/runs?head_sha=${sha}.json`] = failedRun(number, sha, '2099-01-01T01:00:00Z');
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

export const opened = (log: string) =>
  requestLog(log)
    .filter(({ method, url }) => method === 'POST' && new URL(url).pathname === `/repos/${repo}/pulls`)
    .map(({ body }) => JSON.parse(body) as { head: string; base: string; body: string });

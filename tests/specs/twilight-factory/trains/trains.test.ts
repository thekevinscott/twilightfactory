/**
 * Trains from the outside (#2376): tf started with `merge = "train"` on a repo whose origin is a local bare repo, and
 * watched only through what it pushes there and what it sends GitHub. No spec here imports tf's code, as #2367 asks.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'curtaincall/vitest';
import { describe, expect, vi } from 'vitest';

const repo = 'thekevinscott/twilightfactory';
const env = { GH_TOKEN: 'gho_trains', TF_POLL_MS: '50', TF_REFRESH_MS: '200' };
const TRAIN_PR = 40;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();

const branch = (origin: string, name: string) => {
  try {
    return git(origin, 'rev-parse', '--verify', '-q', `refs/heads/${name}`);
  } catch {
    return '';
  }
};

const contains = (origin: string, ancestor: string, descendant: string) => {
  try {
    git(origin, 'merge-base', '--is-ancestor', ancestor, descendant);
    return true;
  } catch {
    return false;
  }
};

const pushed = (origin: string, name: string) =>
  vi.waitFor(
    () => {
      const head = branch(origin, name);
      if (head === '') {
        throw new Error(`no ${name} on origin`);
      }
      return head;
    },
    { timeout: 15_000, interval: 100 },
  );

// tf's checkout with merge = "train" on main, and per pull request one commit past main at refs/pull/<n>/head on
// origin, as GitHub keeps them.
const trainRepo = (pulls: number[]) => {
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
const pushTrain = (cwd: string, main: string, heads: Map<number, string>) => {
  git(cwd, 'checkout', '-q', '--detach', main);
  for (const [pull, head] of heads) {
    git(cwd, 'merge', '-q', '--no-ff', '-m', `Train: pull request #${pull} from issue-${pull}`, head);
  }
  git(cwd, 'push', '-q', 'origin', 'HEAD:refs/heads/train');
  const train = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'checkout', '-q', 'main');
  return train;
};

const listed = (number: number, ref: string, sha: string, autoMerge = false) => ({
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

// A fixture folder of the spec's own, since the heads it lists are made fresh. Main's ruleset is already set up for
// trains, so tf reads it and writes nothing (#1877). A POST to /pulls answers as GitHub does, with the new pull request.
const fixture = (heads: Map<number, string>, { train, failed }: { train?: string; failed?: string } = {}) => {
  const pulls = [...heads].map(([number, sha]) => listed(number, `issue-${number}`, sha));
  if (train !== undefined) {
    pulls.push(listed(TRAIN_PR, 'train', train, true));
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
    files[`${at}/actions/workflows/train-tests.yml/runs?head_sha=${train}.json`] = {
      total_count: 1,
      workflow_runs: [
        {
          id: 7,
          status: 'completed',
          conclusion: 'failure',
          head_sha: train,
          display_title: 'Train',
          html_url: `https://github.com/${repo}/actions/runs/7`,
          created_at: failed,
          run_started_at: failed,
          updated_at: failed,
        },
      ],
    };
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-trains-fixture-'));
  for (const [file, body] of Object.entries(files)) {
    const target = path.join(dir, 'api.github.com', file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(body));
  }
  return dir;
};

const opened = (log: string) =>
  requestLog(log)
    .filter(({ method, url }) => method === 'POST' && new URL(url).pathname === `/repos/${repo}/pulls`)
    .map(({ body }) => JSON.parse(body) as { head: string; base: string });

/** What tf does under `merge = "train"`, seen from the repo's origin and GitHub's side (#2376). */
describe('Trains, from outside', () => {
  /**
   * With open pull requests and no train, tf builds `train` from main with each head merged in, pushes it, and opens
   * its pull request into main with auto-merge on, so the batch lands once its tests pass.
   */
  test('It builds the train from main with each open head and opens its pull request into main with auto-merge on', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(heads), log: requests.log, cwd, env });

    const train = await pushed(origin, 'train');
    const merges = git(origin, 'rev-list', '--first-parent', '--merges', `${main}..${train}`).split('\n');
    expect(merges.map(merge => git(origin, 'rev-parse', `${merge}^2`)).toSorted()).toEqual([...heads.values()].toSorted());
    expect(git(origin, 'rev-parse', `${merges.at(-1)}^1`)).toBe(main);

    const autoMerge = await requests.next(({ url, body }) => url.endsWith('/graphql') && body.includes('PR_41'));
    expect(opened(requests.log)).toContainEqual(expect.objectContaining({ head: 'train', base: 'main' }));
    expect(JSON.parse(autoMerge.body).variables).toEqual({ pullRequestId: 'PR_41', mergeMethod: 'MERGE' });
  }, 45_000);

  /**
   * A train whose tests failed with two pull requests on it splits: each half goes on a fix train of its own,
   * `train-fix-<lowest>`, built from main and opened as a pull request into main, so the halves are tested apart.
   */
  test('It splits a failed train of two pull requests into two fix trains, each with its pull request into main', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const train = pushTrain(cwd, main, heads);
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(heads, { train, failed: '2099-01-01T01:00:00Z' }), log: requests.log, cwd, env });

    const first = await pushed(origin, 'train-fix-12');
    const second = await pushed(origin, 'train-fix-15');
    expect([contains(origin, main, first), contains(origin, heads.get(12) ?? '', first), contains(origin, heads.get(15) ?? '', first)]).toEqual([
      true,
      true,
      false,
    ]);
    expect([contains(origin, main, second), contains(origin, heads.get(15) ?? '', second), contains(origin, heads.get(12) ?? '', second)]).toEqual([
      true,
      true,
      false,
    ]);
    await vi.waitFor(() => expect(opened(requests.log).map(({ head }) => head)).toEqual(expect.arrayContaining(['train-fix-12', 'train-fix-15'])), {
      timeout: 15_000,
    });
  }, 45_000);

  /**
   * A failed train with one pull request on it names that one the culprit. tf holds it on `train-fix-<N>` at the
   * head that failed, with no pull request, so nothing tests that head again and the rest ride without it (#1961).
   */
  test('It holds the lone pull request of a failed train at the failed head as the culprit, opening no pull request', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12]);
    const train = pushTrain(cwd, main, heads);
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(heads, { train, failed: '2099-01-01T01:00:00Z' }), log: requests.log, cwd, env });

    expect(await pushed(origin, 'train-fix-12')).toBe(train);
    expect(opened(requests.log)).toEqual([]);
  }, 45_000);
});

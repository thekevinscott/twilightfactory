import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type * as gh from 'twilight-gh';
import { RUNS_DIR } from './actions-runs.js';
import { TRAIN_WORKFLOW } from './fix-train.js';
import { PULL_REQUESTS_DIR } from './pull-request-files.js';
import { git } from './train-refs.js';
import { type Member, type Origin, kindOf, recordTrain, TRAINS_DIR } from './train-lineage.js';
import { serially } from './worktrees.js';

// The lineage of a train tf never recorded, rebuilt from the synced runs (#2688), pull requests (#2694) and git (#2739).

const readJson = <T>(file: string): T | undefined => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
};

const files = <T>(dir: string): T[] => {
  try {
    return readdirSync(dir)
      .filter(name => /^\d+\.json$/.test(name))
      .flatMap(name => readJson<T>(path.join(dir, name)) ?? []);
  } catch {
    return [];
  }
};

const trainRuns = (cwd: string) => files<gh.ActionsRun>(path.join(cwd, RUNS_DIR)).filter(run => run.workflow === TRAIN_WORKFLOW && typeof run.sha === 'string');

const pullRequests = (cwd: string) => files<gh.PullRequestRecord>(path.join(cwd, PULL_REQUESTS_DIR)).filter(pull => Number.isInteger(pull.number));

// A failed train's head is often gone from origin's branches, so it is fetched by sha, as GitHub allows.
const present = async (cwd: string, sha: string) => {
  const has = () =>
    git(cwd, 'cat-file', '-e', `${sha}^{commit}`).then(
      () => true,
      () => false,
    );
  if (await has()) {
    return true;
  }
  await serially(() => git(cwd, 'fetch', '-q', '--no-write-fetch-head', 'origin', sha)).catch(() => undefined);
  return has();
};

const MERGE = /^(?:Fix train|Train): pull request #(?<pull>\d+)/;

// Walks the build's first parents back over tf's merges: each one's second parent is a member's head, and the first
// commit that is not one is the main it was built on. None for a build git no longer has.
const membersOf = async (cwd: string, sha: string): Promise<{ base: string | null; members: Member[] } | undefined> => {
  if (!(await present(cwd, sha))) {
    return undefined;
  }
  const log = await git(cwd, 'log', '--first-parent', '--format=%H %P%x09%s', '-n', '200', sha).catch(() => '');
  const members: Member[] = [];
  for (const line of log.split('\n')) {
    const [hashes = '', subject = ''] = line.split('\t');
    const [commit = '', , second] = hashes.split(' ');
    const match = MERGE.exec(subject);
    if (!(match && second)) {
      return { base: commit || null, members: members.toReversed() };
    }
    members.push({ pull_request: Number(match.groups?.pull), head: second });
  }
  return { base: null, members: members.toReversed() };
};

const newestFirst = (a: gh.ActionsRun, b: gh.ActionsRun) => b.id - a.id;

const newestPull = (pulls: gh.PullRequestRecord[]) => pulls.toSorted((a, b) => b.number - a.number)[0]?.number;

const splitParent = (branch: string, pulls: gh.PullRequestRecord[]) => {
  const halves = /^split-(?<train>\d+)-(?:\d+-)?(?<halves>[ab]+)$/.exec(branch)?.groups;
  if (!halves) {
    return;
  }
  return halves.halves?.length === 1 ? Number(halves.train) : newestPull(pulls.filter(({ head }) => head === branch.slice(0, -1)));
};

// A split half names the train it came from: `split-40-a` is from #40, `split-40-ab` from the pull request of `split-40-a`.
const splitOrigin = (branch: string, runs: gh.ActionsRun[], pulls: gh.PullRequestRecord[]): Origin => {
  const parentPullRequest = splitParent(branch, pulls);
  const failed = runs.filter(({ conclusion }) => conclusion === 'failure').toSorted(newestFirst);
  const lastHead = pulls.find(({ number }) => number === parentPullRequest)?.headSha;
  const parentRun =
    failed.find(({ sha }) => sha === lastHead) ?? failed.find(run => parentPullRequest !== undefined && run.pullRequests.includes(parentPullRequest));
  const parentSha = lastHead ?? parentRun?.sha;
  return {
    kind: 'split',
    trigger: 'split',
    ...(parentSha ? { parentSha } : {}),
    ...(parentRun ? { parentRun: parentRun.id } : {}),
    ...(parentPullRequest === undefined ? {} : { parentPullRequest }),
  };
};

const originOf = (branch: string, runs: gh.ActionsRun[], pulls: gh.PullRequestRecord[]): Origin | undefined => {
  const kind = kindOf(branch);
  if (kind === 'culprit') {
    return undefined;
  }
  if (kind === 'split') {
    return splitOrigin(branch, runs, pulls);
  }
  return { kind, trigger: kind === 'regular' ? 'build' : kind };
};

const recorded = (cwd: string, sha: string) => existsSync(path.join(cwd, TRAINS_DIR, `${sha}.json`));

const reconstruct = async (cwd: string, run: gh.ActionsRun, runs: gh.ActionsRun[], pulls: gh.PullRequestRecord[]) => {
  if (!run.branch || recorded(cwd, run.sha)) {
    return;
  }
  const origin = originOf(run.branch, runs, pulls);
  if (!origin) {
    return;
  }
  const pullRequest = run.pullRequests[0] ?? newestPull(pulls.filter(pull => pull.head === run.branch && pull.headSha === run.sha));
  const built = await membersOf(cwd, run.sha);
  if (built) {
    recordTrain(cwd, run.branch, pullRequest ?? null, origin, { sha: run.sha, ...built, leftOut: [] }, { builtAt: run.createdAt, reconstructed: true });
  }
};

// One synced run's build, when tf has no record of it.
export const backfillRun = async (cwd: string, run: gh.ActionsRun) => {
  if (run.workflow !== TRAIN_WORKFLOW || recorded(cwd, run.sha)) {
    return;
  }
  await reconstruct(cwd, run, trainRuns(cwd), pullRequests(cwd)).catch(() => undefined);
};

// Every synced train run's build tf has no record of, oldest first.
export const backfillTrains = async (cwd: string) => {
  const runs = trainRuns(cwd);
  const pulls = pullRequests(cwd);
  const oldestFirst = runs.toSorted((a, b) => a.id - b.id);
  for (const run of oldestFirst) {
    await reconstruct(cwd, run, runs, pulls).catch(() => undefined);
  }
};

import { execFile } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import * as gh from 'twilight-gh';
import { type Build, type Member, type Origin, recordTrain } from './train-lineage.js';
import { stillCurrent } from './train-tick-scope.js';
import { serially } from './worktrees.js';

// Every train's one run: train-tests.yml on its pull request, which reports the required check (#1978).
export const TRAIN_WORKFLOW = 'train-tests.yml';

// A fix train is its branch: main plus the heads of its pull requests. Its members are read back from the branch, so tf
// stores nothing (#1803). The branch names its kind (#2580).

export type FixTrainState = 'WAIT' | 'REBUILD' | 'SPLIT' | 'CULPRIT';

export interface FixTrainInput {
  pulls: number[];
  // How many pull requests its build merged, though some may have pushed or closed since (#3135).
  riders?: number;
  // main's head is in the branch's history.
  current: boolean;
  // GitHub says its pull request doesn't merge cleanly into main. Main moving alone rebuilds nothing (#2462).
  conflicting?: boolean;
  // The newest tests run on the branch's head. Cancelled is neither passed nor failed (#2232).
  run: 'none' | 'running' | 'passed' | 'failed' | 'cancelled';
  // tf commented on its lone member after the failed run, as its agent's comment.md is posted.
  answered: boolean;
  // A train run waits for a runner, or tf started one this tick (#2330).
  runnersFull?: boolean;
}

// WAIT covers a green one too, behind main or not: its pull request's auto-merge lands it (#2462). A failed one of one
// pull request stays the culprit behind main until its agent answered, so main moving right after the failure retries nothing (#2231).
// REBUILD and SPLIT start train runs, so they wait while the runners are full (#2330). CULPRIT starts none.
export const fixTrainState = (input: FixTrainInput): FixTrainState => {
  const { pulls, riders = pulls.length, current, conflicting = false, run, answered, runnersFull = false } = input;
  const lone = pulls.length === 1 && riders <= 1;
  if (run === 'failed' && lone && (current || !answered)) {
    return 'CULPRIT';
  }
  // A run in progress finishes, even on a conflict: rebuilding would cancel it (#2320).
  if (run === 'running') {
    return 'WAIT';
  }
  // A cancelled run never passes the required check, so it is rebuilt to run again (#2232). A lone culprit its agent
  // answered is retried on the newer main (#2231).
  const answeredCulprit = run === 'failed' && lone;
  if (conflicting || run === 'cancelled' || answeredCulprit) {
    return runnersFull ? 'WAIT' : 'REBUILD';
  }
  if (run !== 'failed') {
    return 'WAIT';
  }
  return runnersFull ? 'WAIT' : 'SPLIT';
};

const ascending = (pulls: number[]) => pulls.toSorted((a, b) => a - b);

export const splitTrain = (pulls: number[]): [number[], number[]] => {
  const sorted = ascending(pulls);
  const half = Math.ceil(sorted.length / 2);
  return [sorted.slice(0, half), sorted.slice(half)];
};

// Every train but `train`, named by kind (#2580). `train-fix-<N>` was the one name for all of them; open ones finish under it.
export const isFixTrainBranch = (branch: string) => branch !== 'train' && gh.isTrainBranch(branch);

// Globs over origin's branches that cover every fix train, for fetch and for-each-ref; filter with isFixTrainBranch.
export const FIX_TRAIN_GLOBS = ['train-*', 'split-*', 'fork-*', 'culprit-*'];

export const forkBranch = (pull: number) => `fork-${pull}`;

export const culpritBranch = (pull: number) => `culprit-${pull}`;

// Another regular train, started while one is testing (#2217): the lowest number from 2 that no branch has.
export const nextTrainBranch = (taken: Iterable<string>) => {
  const names = new Set(taken);
  let number = 2;
  while (names.has(`train-${number}`)) {
    number += 1;
  }
  return `train-${number}`;
};

// The halves of a failed train, after its pull request. A half that splits again adds a letter. A train pull request
// that fails again while an earlier split of it is open numbers its next split, so it never overwrites those halves (#2722).
export const splitBranches = (branch: string, pullRequest: number, taken: Iterable<string> = []): [string, string] => {
  if (branch.startsWith('split-')) {
    return [`${branch}a`, `${branch}b`];
  }
  const names = [...taken];
  const stem = (n: number) => (n === 1 ? `split-${pullRequest}-` : `split-${pullRequest}-${n}-`);
  const open = (n: number) => names.some(name => new RegExp(`^${stem(n)}[ab]+$`).test(name));
  let nth = 1;
  while (open(nth)) {
    nth += 1;
  }
  return [`${stem(nth)}a`, `${stem(nth)}b`];
};

export const trainTitle = (branch: string) => {
  const { next, pull, split, half, fork } =
    /^(?:train-(?<next>\d+)|split-(?<pull>\d+)-(?:(?<split>\d+)-)?(?<half>[ab]+)|fork-(?<fork>\d+))$/.exec(branch)?.groups ?? {};
  if (next) {
    return `Train ${next}`;
  }
  if (pull && half) {
    const which = split ? `Split ${split}` : 'Split';
    return `${which} of #${pull}, half ${half}`;
  }
  return fork ? `Fork of #${fork}` : `Fix train ${branch}`;
};

export const git = async (cwd: string, ...args: string[]) => {
  if (args[0] === 'push') {
    stillCurrent();
  }
  return (await promisify(execFile)('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })).stdout.trim();
};

const isAncestor = (cwd: string, ancestor: string, descendant: string) =>
  git(cwd, 'merge-base', '--is-ancestor', ancestor, descendant).then(
    () => true,
    () => false,
  );

// Queued with tf's other git writes, so it never races the pull of main on a ref lock (#2239).
const fetchBranch = async (cwd: string, branch: string) => {
  await serially(() => git(cwd, 'fetch', '-q', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`));
  return `refs/remotes/origin/${branch}`;
};

// A checkout without an identity still merges; tf's own carries the bot's.
export const identity = async (cwd: string) =>
  (await git(cwd, 'config', 'user.email').then(
    () => true,
    () => false,
  ))
    ? []
    : ['-c', 'user.name=twilight factory', '-c', 'user.email=tf@localhost'];

// Rebuilds the branch from main with each pull request's head; one that conflicts is left out. Returns what it built; its members
// are the ones merged (#2721).
// An open fix train passes its own branch, so it keeps its pull request when its lowest member leaves (#2230).
// Each merge names its pull request's branch, as a regular train's does, so tf throughput counts its issue (#2727).
export const buildFixTrain = async (cwd: string, pulls: number[], branch: string, branches: ReadonlyMap<number, string>): Promise<Build> => {
  const main = await fetchBranch(cwd, 'main');
  const dir = await mkdtemp(path.join(tmpdir(), `tf-${branch}-`));
  await git(cwd, 'worktree', 'add', '-q', '--detach', dir, main);
  const members: Member[] = [];
  const leftOut: Member[] = [];
  try {
    const as = await identity(dir);
    const base = await git(dir, 'rev-parse', 'HEAD');
    for (const pull of ascending(pulls)) {
      await git(dir, 'fetch', '-q', 'origin', `refs/pull/${pull}/head`);
      const head = await git(dir, 'rev-parse', 'FETCH_HEAD');
      const merged = await git(dir, ...as, 'merge', '-q', '--no-ff', '-m', fixTrainMessage(pull, branches.get(pull)), 'FETCH_HEAD').then(
        () => true,
        () => false,
      );
      if (!merged) {
        await git(dir, 'merge', '--abort').catch(() => undefined);
      }
      (merged ? members : leftOut).push({ pull_request: pull, head });
    }
    await git(dir, 'push', '-q', '--force', 'origin', `HEAD:refs/heads/${branch}`);
    return { sha: await git(dir, 'rev-parse', 'HEAD'), base, members, leftOut };
  } finally {
    await git(cwd, 'worktree', 'remove', '--force', dir);
  }
};

const fixTrainMessage = (pull: number, branch: string | undefined) => {
  const message = `Fix train: pull request #${pull}`;
  return branch ? `${message} from ${branch}` : message;
};

// The pull requests whose heads are merged into the branch, out of the open ones given.
export const fixTrainMembers = async (cwd: string, branch: string, heads: { number: number; head: string }[]): Promise<number[]> => {
  const ref = await fetchBranch(cwd, branch);
  const merged = await Promise.all(heads.map(({ head }) => isAncestor(cwd, head, ref)));
  return ascending(heads.filter((_, index) => merged[index]).map(({ number }) => number));
};

// A green result counts only when it was tested on the current main.
export const fixTrainCurrent = async (cwd: string, branch: string): Promise<boolean> => {
  const main = await fetchBranch(cwd, 'main');
  return isAncestor(cwd, main, await fetchBranch(cwd, branch));
};

type GitHub = ReturnType<typeof gh.client>;

// A branch that already has an open pull request keeps it; the force-push updates its head, and its body is rewritten
// to name the new members (#2233). Returns its number, if it has one.
const relistFixTrain = async (github: GitHub, repo: string, branch: string, body: string) => {
  const open = (await gh.branchPullRequests(github, repo, branch)).filter(({ closed }) => !closed);
  for (const { number } of open) {
    await gh.updatePullRequestBody(github, repo, number, body);
  }
  return open[0]?.number;
};

const whyOf = (branch: string) => {
  if (branch.startsWith('fork-')) {
    return 'forked off the train';
  }
  return /^train-\d+$/.test(branch) ? 'started while another train was testing' : 'split from a failed train';
};

const fixTrainBody = (branch: string, members: number[]) =>
  `A train: main with these pull requests, ${whyOf(branch)}.\n\n${ascending(members)
    .map(pull => `- #${pull}`)
    .join('\n')}`;

// A rebuild's pull request names the members it merged, not the ones it was asked for (#2721).
export const relistRebuilt = async (github: GitHub, repo: string, number: number, branch: string, members: number[]) =>
  gh.updatePullRequestBody(github, repo, number, fixTrainBody(branch, members));

// Opens the branch's pull request into main with auto-merge on, listing the members its build merged (#2721). Returns
// the number of its open pull request, if any.
export const openFixTrain = async (github: GitHub, repo: string, branch: string, members: number[]) => {
  const body = fixTrainBody(branch, members);
  const opened = await gh.openPullRequest(github, repo, { head: branch, base: 'main', title: trainTitle(branch), body }).catch((error: { status?: number }) => {
    if (error.status === 422) {
      return null;
    }
    throw error;
  });
  if (!opened) {
    return relistFixTrain(github, repo, branch, body);
  }
  await gh.enableAutoMerge(github, { nodeId: opened.nodeId, draft: false });
  return opened.number;
};

export const NO_PULL_REQUEST = 'a fix train has no pull request';

// Builds and opens a fix train. Returns whether its pull request is open, which starts its run. A branch left with
// none is deleted: its members would stay suspects with no run to clear them (#2389).
export const startFixTrain = async (
  cwd: string,
  github: GitHub,
  repo: string,
  branch: string,
  pulls: number[],
  branches: ReadonlyMap<number, string>,
  onError: (error: Error) => void,
  origin: Origin,
) => {
  const built = await buildFixTrain(cwd, pulls, branch, branches);
  const number = await openFixTrain(
    github,
    repo,
    branch,
    built.members.map(({ pull_request }) => pull_request),
  );
  if (number !== undefined) {
    recordTrain(cwd, branch, number, origin, built);
    return true;
  }
  await git(cwd, 'push', '-q', 'origin', '--delete', branch);
  onError(new Error(NO_PULL_REQUEST));
  return false;
};

// A failed train with more than one pull request becomes two fix trains, each with its own pull request into main,
// named after the failed train's. Returns whether either opened.
export const splitFailedTrain = async (
  cwd: string,
  github: GitHub,
  repo: string,
  failed: { branch: string; number: number; headSha: string },
  pulls: number[],
  branches: ReadonlyMap<number, string>,
  onError: (error: Error) => void = () => undefined,
  run?: number,
) => {
  const listing = await git(cwd, 'ls-remote', '--heads', 'origin', `refs/heads/split-${failed.number}-*`);
  const taken = listing.split('\n').map(line => line.replace(/^.*\trefs\/heads\//, ''));
  const names = splitBranches(failed.branch, failed.number, taken);
  const origin: Origin = {
    kind: 'split',
    trigger: 'split',
    parentSha: failed.headSha,
    parentPullRequest: failed.number,
    ...(run === undefined ? {} : { parentRun: run }),
  };
  let started = false;
  for (const [index, half] of splitTrain(pulls).entries()) {
    if (half.length > 0) {
      started = (await startFixTrain(cwd, github, repo, names[index] ?? '', half, branches, onError, origin)) || started;
    }
  }
  return started;
};

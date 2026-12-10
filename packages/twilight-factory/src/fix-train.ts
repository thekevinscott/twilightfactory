import { execFile } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import * as gh from 'twilight-gh';
import { stillCurrent } from './train-tick-scope.js';
import { serially } from './worktrees.js';

// Every train's one run: train-tests.yml on its pull request, which reports the required check (#1978).
export const TRAIN_WORKFLOW = 'train-tests.yml';

// A fix train is its branch, train-fix-<lowest pull request> when split: main plus the heads of half a failed train's pull requests.
// Its members are read back from the branch, so tf stores nothing (#1803).

export type FixTrainState = 'WAIT' | 'REBUILD' | 'SPLIT' | 'CULPRIT';

export interface FixTrainInput {
  pulls: number[];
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
export const fixTrainState = ({ pulls, current, conflicting = false, run, answered, runnersFull = false }: FixTrainInput): FixTrainState => {
  if (run === 'failed' && pulls.length === 1 && (current || !answered)) {
    return 'CULPRIT';
  }
  // A run in progress finishes, even on a conflict: rebuilding would cancel it (#2320).
  if (run === 'running') {
    return 'WAIT';
  }
  // A cancelled run never passes the required check, so it is rebuilt to run again (#2232). A lone culprit its agent
  // answered is retried on the newer main (#2231).
  const answeredCulprit = run === 'failed' && pulls.length === 1;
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

export const FIX_TRAIN_PREFIX = 'train-fix-';

export const fixTrainBranch = (pulls: number[]) => `${FIX_TRAIN_PREFIX}${Math.min(...pulls)}`;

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

// A rebuild's record of a pull request it left out for conflicting, so it stays off the regular train until it pushes (#2234).
export const leftOutRecord = (pull: number, head: string) => `Fix train: left out pull request #${pull} at ${head}`;

export const leftOutRecords = (text: string) =>
  [...text.matchAll(/^Fix train: left out pull request #(?<pull>\d+) at (?<head>[0-9a-f]{40})$/gm)].map(({ groups }) => ({
    pull: Number(groups?.pull),
    head: groups?.head ?? '',
  }));

// The left-out records already on the branch, so a later rebuild doesn't free them.
const earlierLeftOut = async (cwd: string, branch: string, main: string) => {
  const ref = `refs/remotes/origin/${branch}`;
  const exists = await git(cwd, 'rev-parse', '--verify', '-q', ref).then(
    () => true,
    () => false,
  );
  return exists ? leftOutRecords(await git(cwd, 'log', '--format=%B', ref, '--not', main)) : [];
};

// Rebuilds the branch from main with each pull request's head; one that conflicts is left out, and recorded in an empty
// commit on top while its head is unchanged. Returns the branch.
// An open fix train passes its own branch, so it keeps its pull request when its lowest member leaves (#2230).
export const buildFixTrain = async (cwd: string, pulls: number[], branch = fixTrainBranch(pulls)): Promise<string> => {
  const main = await fetchBranch(cwd, 'main');
  const earlier = await earlierLeftOut(cwd, branch, main);
  const dir = await mkdtemp(path.join(tmpdir(), `tf-${branch}-`));
  await git(cwd, 'worktree', 'add', '-q', '--detach', dir, main);
  try {
    const as = await identity(dir);
    const leftOut: string[] = [];
    for (const pull of ascending(pulls)) {
      await git(dir, 'fetch', '-q', 'origin', `refs/pull/${pull}/head`);
      const merged = await git(dir, ...as, 'merge', '-q', '--no-ff', '-m', `Fix train: pull request #${pull}`, 'FETCH_HEAD').then(
        () => true,
        () => false,
      );
      if (!merged) {
        await git(dir, 'merge', '--abort').catch(() => undefined);
        leftOut.push(leftOutRecord(pull, await git(dir, 'rev-parse', 'FETCH_HEAD')));
      }
    }
    for (const { pull, head } of earlier) {
      if (pulls.includes(pull)) {
        continue;
      }
      const current = await git(dir, 'fetch', '-q', 'origin', `refs/pull/${pull}/head`).then(
        () => git(dir, 'rev-parse', 'FETCH_HEAD'),
        () => '',
      );
      if (current === head) {
        leftOut.push(leftOutRecord(pull, head));
      }
    }
    if (leftOut.length > 0) {
      await git(dir, ...as, 'commit', '-q', '--allow-empty', '-m', leftOut.join('\n'));
    }
    await git(dir, 'push', '-q', '--force', 'origin', `HEAD:refs/heads/${branch}`);
    return branch;
  } finally {
    await git(cwd, 'worktree', 'remove', '--force', dir);
  }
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
// to name the new members (#2233). Returns whether it has one.
const relistFixTrain = async (github: GitHub, repo: string, branch: string, body: string) => {
  const open = (await gh.branchPullRequests(github, repo, branch)).filter(({ closed }) => !closed);
  for (const { number } of open) {
    await gh.updatePullRequestBody(github, repo, number, body);
  }
  return open.length > 0;
};

// Opens the branch's pull request into main with auto-merge on. Returns whether the branch has an open pull request.
export const openFixTrain = async (github: GitHub, repo: string, branch: string, pulls: number[], why = 'split from a failed train') => {
  const list = ascending(pulls)
    .map(pull => `- #${pull}`)
    .join('\n');
  const body = `A fix train: main with these pull requests, ${why}.\n\n${list}`;
  const opened = await gh
    .openPullRequest(github, repo, { head: branch, base: 'main', title: `Fix train ${branch}`, body })
    .catch((error: { status?: number }) => {
      if (error.status === 422) {
        return null;
      }
      throw error;
    });
  if (!opened) {
    return relistFixTrain(github, repo, branch, body);
  }
  await gh.enableAutoMerge(github, { nodeId: opened.nodeId, draft: false });
  return true;
};

export const NO_PULL_REQUEST = 'a fix train has no pull request';

// Builds and opens a fix train. Returns whether its pull request is open, which starts its run. A branch left with
// none is deleted: its members would stay suspects with no run to clear them (#2389).
export const startFixTrain = async (cwd: string, github: GitHub, repo: string, pulls: number[], onError: (error: Error) => void, why?: string) => {
  const branch = await buildFixTrain(cwd, pulls);
  if (await openFixTrain(github, repo, branch, pulls, why)) {
    return true;
  }
  await git(cwd, 'push', '-q', 'origin', '--delete', branch);
  onError(new Error(NO_PULL_REQUEST));
  return false;
};

// A failed train with more than one pull request becomes two fix trains, each with its own pull request into main.
// Returns whether either opened.
export const splitFailedTrain = async (cwd: string, github: GitHub, repo: string, pulls: number[], onError: (error: Error) => void = () => undefined) => {
  let started = false;
  for (const half of splitTrain(pulls)) {
    started = (await startFixTrain(cwd, github, repo, half, onError)) || started;
  }
  return started;
};

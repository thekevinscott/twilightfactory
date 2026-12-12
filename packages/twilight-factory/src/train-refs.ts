import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as gh from 'twilight-gh';
import { FIX_TRAIN_GLOBS, type FixTrainInput, isFixTrainBranch } from './fix-train.js';
import { clearStaleRefLocks } from './ref-locks.js';
import { stillCurrent } from './train-tick-scope.js';
import { serially } from './worktrees.js';

// Git refs and GitHub runs that the train tick and the system view read.

export const TRAIN_BRANCH = 'train';
// The check train-tests.yml reports on a train's pull request, which main's ruleset requires under trains.
export const TRAIN_CHECK = 'Train tests';
export const MAIN = 'refs/remotes/origin/main';
export const TRAIN = `refs/remotes/origin/${TRAIN_BRANCH}`;

export const git = async (cwd: string, ...args: string[]) => {
  if (args[0] === 'push') {
    stillCurrent();
  }
  return (await promisify(execFile)('git', args, { cwd, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })).stdout.trim();
};

export const lines = (text: string) => (text ? text.split('\n') : []);

export const isAncestor = (cwd: string, ancestor: string, descendant: string) =>
  git(cwd, 'merge-base', '--is-ancestor', ancestor, descendant).then(
    () => true,
    () => false,
  );

export const hasRef = (cwd: string, ref: string) =>
  git(cwd, 'rev-parse', '--verify', '-q', ref).then(
    () => true,
    () => false,
  );

// Main, train and the fix trains of every kind in one fetch, so a deleted fix train drops out of the suspects; then the open heads.
// Queued with tf's other git writes, so it never races the pull of main on a ref lock (#2239).
// GitHub can list a pull request before its head ref exists (#2238): on a failed fetch, each head is fetched alone and
// the ones missing are left out, for a later tick.
export const fetchRefs = (cwd: string, pulls: number[]): Promise<Set<number>> =>
  serially(async () => {
    await clearStaleRefLocks(cwd);
    await git(
      cwd,
      'fetch',
      '-q',
      '--prune',
      'origin',
      `+refs/heads/main:${MAIN}`,
      `+refs/heads/${TRAIN_BRANCH}*:${TRAIN}*`,
      ...FIX_TRAIN_GLOBS.filter(glob => !glob.startsWith(TRAIN_BRANCH)).map(glob => `+refs/heads/${glob}:refs/remotes/origin/${glob}`),
    );
    const fetch = (numbers: number[]) =>
      git(cwd, 'fetch', '-q', 'origin', ...numbers.map(number => `refs/pull/${number}/head`)).then(
        () => true,
        () => false,
      );
    if (pulls.length === 0 || (await fetch(pulls))) {
      return new Set(pulls);
    }
    const fetched = new Set<number>();
    for (const number of pulls) {
      if (await fetch([number])) {
        fetched.add(number);
      }
    }
    return fetched;
  });

const isTrainHead = (head: string) => head === TRAIN_BRANCH || isFixTrainBranch(head);

export const isFeeder = (pull: Pick<gh.OpenPull, 'base' | 'draft' | 'head'>) => pull.base === 'main' && !pull.draft && !isTrainHead(pull.head);

export const isTrain = (pull: gh.OpenPull) => pull.base === 'main' && isTrainHead(pull.head);

export const runOf = (run: gh.Run | null): FixTrainInput['run'] => {
  if (run === null) {
    return 'none';
  }
  if (run.status !== 'completed') {
    return 'running';
  }
  if (!gh.tested(run)) {
    return 'cancelled';
  }
  return gh.isRed(run) ? 'failed' : 'passed';
};

// The open feeders whose heads are in the branch and not on main.
export const membersOf = async (cwd: string, ref: string, listed: gh.OpenPull[]) => {
  const inside = await Promise.all(listed.map(async ({ headSha }) => (await isAncestor(cwd, headSha, ref)) && !(await isAncestor(cwd, headSha, MAIN))));
  return listed
    .filter((_, index) => inside[index])
    .map(({ number }) => number)
    .toSorted((a, b) => a - b);
};

// How many pull requests the branch's build merged: its first-parent merges past main, whatever the riders did since (#3135).
export const ridersOf = async (cwd: string, ref: string) => Number(await git(cwd, 'rev-list', '--count', '--first-parent', '--merges', ref, '--not', MAIN));

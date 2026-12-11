import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { FIX_TRAIN_GLOBS, isFixTrainBranch } from './fix-train.js';

export interface TrainPull {
  number: number;
  head: string;
}

const git = async (cwd: string, ...args: string[]) => (await promisify(execFile)('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout.trim();

const lines = (text: string) => (text ? text.split('\n') : []);

const isNextTrain = (ref: string) => /^refs\/remotes\/origin\/train-\d+$/.test(ref);

const merges = (cwd: string, head: string, onto: string) =>
  git(cwd, 'merge-tree', '--write-tree', onto, head).then(
    () => true,
    () => false,
  );

// A pull request is a suspect while any of its commits off main is in an open fix train, so a push on top keeps it out (#1804).
// One that doesn't merge onto an open fix train is one a rebuild left out, so it stays out too until a push makes it
// merge (#2234), whatever main says: a split's left-out is a suspect without a verdict (#2731). Only a second regular
// train's left-out rides once it merges onto main: it was never on a failed train (#2721). Read from git each time, so
// the fix train carries no record of it (#2270). Reads origin's refs as last fetched; the caller fetches.
export const regularTrainPulls = async (cwd: string, pulls: TrainPull[]): Promise<number[]> => {
  const fixTrains = lines(await git(cwd, 'for-each-ref', '--format=%(refname)', ...FIX_TRAIN_GLOBS.map(glob => `refs/remotes/origin/${glob}`))).filter(ref =>
    isFixTrainBranch(ref.slice('refs/remotes/origin/'.length)),
  );
  const suspect = new Set(fixTrains.length > 0 ? lines(await git(cwd, 'rev-list', ...fixTrains, '--not', 'refs/remotes/origin/main')) : []);
  if (suspect.size === 0) {
    return pulls.map(pull => pull.number);
  }
  const riders: number[] = [];
  for (const pull of pulls) {
    const own = lines(await git(cwd, 'rev-list', pull.head, '--not', 'refs/remotes/origin/main'));
    if (own.some(commit => suspect.has(commit))) {
      continue;
    }
    const clean = await Promise.all(fixTrains.map(fixTrain => merges(cwd, pull.head, fixTrain)));
    const conflicts = fixTrains.filter((_, index) => !clean[index]);
    if (conflicts.length === 0 || (conflicts.every(isNextTrain) && (await merges(cwd, pull.head, 'refs/remotes/origin/main')))) {
      riders.push(pull.number);
    }
  }
  return riders;
};

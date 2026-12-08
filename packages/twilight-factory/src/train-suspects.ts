import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export interface TrainPull {
  number: number;
  head: string;
}

const git = async (cwd: string, ...args: string[]) => (await promisify(execFile)('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout.trim();

const lines = (text: string) => (text ? text.split('\n') : []);

// Commits held by an open fix train and not yet on main. Reads origin's refs as last fetched; the caller fetches.
const suspectCommits = async (cwd: string): Promise<Set<string>> => {
  const fixTrains = lines(await git(cwd, 'for-each-ref', '--format=%(refname)', 'refs/remotes/origin/train-fix-*'));
  if (fixTrains.length === 0) {
    return new Set();
  }
  return new Set(lines(await git(cwd, 'rev-list', ...fixTrains, '--not', 'refs/remotes/origin/main')));
};

// A pull request is a suspect while any of its commits off main is in an open fix train, so a push on top keeps it out (#1804).
export const regularTrainPulls = async (cwd: string, pulls: TrainPull[]): Promise<number[]> => {
  const suspect = await suspectCommits(cwd);
  if (suspect.size === 0) {
    return pulls.map(pull => pull.number);
  }
  const riders: number[] = [];
  for (const pull of pulls) {
    const own = lines(await git(cwd, 'rev-list', pull.head, '--not', 'refs/remotes/origin/main'));
    if (own.every(commit => !suspect.has(commit))) {
      riders.push(pull.number);
    }
  }
  return riders;
};

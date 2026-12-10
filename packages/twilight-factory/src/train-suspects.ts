import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { leftOutRecords } from './fix-train.js';

export interface TrainPull {
  number: number;
  head: string;
}

const git = async (cwd: string, ...args: string[]) => (await promisify(execFile)('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout.trim();

const lines = (text: string) => (text ? text.split('\n') : []);

interface Suspects {
  commits: Set<string>;
  // A pull request's head as an open fix train's rebuild left it out for conflicting.
  leftOut: Set<string>;
}

// Commits held by an open fix train and not yet on main. Reads origin's refs as last fetched; the caller fetches.
const suspects = async (cwd: string): Promise<Suspects> => {
  const fixTrains = lines(await git(cwd, 'for-each-ref', '--format=%(refname)', 'refs/remotes/origin/train-fix-*'));
  if (fixTrains.length === 0) {
    return { commits: new Set(), leftOut: new Set() };
  }
  const commits = new Set(lines(await git(cwd, 'rev-list', ...fixTrains, '--not', 'refs/remotes/origin/main')));
  const messages = await git(cwd, 'log', '--format=%B', ...fixTrains, '--not', 'refs/remotes/origin/main');
  return { commits, leftOut: new Set(leftOutRecords(messages).map(({ pull, head }) => `${pull} ${head}`)) };
};

// A pull request is a suspect while any of its commits off main is in an open fix train, so a push on top keeps it out (#1804).
// One a rebuild left out for conflicting stays a suspect until it pushes (#2234).
export const regularTrainPulls = async (cwd: string, pulls: TrainPull[]): Promise<number[]> => {
  const suspect = await suspects(cwd);
  if (suspect.commits.size === 0) {
    return pulls.map(pull => pull.number);
  }
  const riders: number[] = [];
  for (const pull of pulls) {
    if (suspect.leftOut.has(`${pull.number} ${pull.head}`)) {
      continue;
    }
    const own = lines(await git(cwd, 'rev-list', pull.head, '--not', 'refs/remotes/origin/main'));
    if (own.every(commit => !suspect.commits.has(commit))) {
      riders.push(pull.number);
    }
  }
  return riders;
};

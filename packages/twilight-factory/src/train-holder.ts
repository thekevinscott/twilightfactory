import { git, lines, MAIN } from './train-refs.js';

// A pull request that touches paths others keep adding to, as a move does, conflicts again each time a train lands one
// of them, so it could wait forever (#2844). Once its agent has merged main in and it conflicts again, it holds back the
// newer pull requests whose own changes would conflict with it, until it lands. Read from git each tick, nothing stored.

export interface HeldPull {
  number: number;
  head: string;
  conflicting: boolean;
}

// A head left alone this long no longer holds the others back, so an abandoned one can't clog the trains.
export const HOLD_FOR_MS = 24 * 60 * 60_000;

const mergedMainIn = async (cwd: string, head: string) => lines(await git(cwd, 'rev-list', '--merges', '-1', head, '--not', MAIN)).length > 0;

const committedAt = async (cwd: string, head: string) => Number(await git(cwd, 'log', '-1', '--format=%ct', head)) * 1000;

// Applies only the pull request's own changes, from where it left main, onto the holder's head.
const clashes = async (cwd: string, holder: string, head: string) => {
  const base = await git(cwd, 'merge-base', head, MAIN);
  return git(cwd, 'merge-tree', '--write-tree', `--merge-base=${base}`, holder, head).then(
    () => false,
    () => true,
  );
};

const holderOf = async (cwd: string, pulls: HeldPull[], now: number): Promise<HeldPull | undefined> => {
  const oldestFirst = pulls.filter(p => p.conflicting).toSorted((a, b) => a.number - b.number);
  for (const pull of oldestFirst) {
    if (now - (await committedAt(cwd, pull.head)) < HOLD_FOR_MS && (await mergedMainIn(cwd, pull.head))) {
      return pull;
    }
  }
};

// The numbers of the pull requests the oldest such holder keeps off the trains this tick.
export const heldPulls = async (cwd: string, pulls: HeldPull[], now = Date.now()): Promise<Set<number>> => {
  const holder = await holderOf(cwd, pulls, now);
  const held = new Set<number>();
  if (!holder) {
    return held;
  }
  for (const pull of pulls) {
    if (pull.number > holder.number && !pull.conflicting && (await clashes(cwd, holder.head, pull.head))) {
      held.add(pull.number);
    }
  }
  return held;
};

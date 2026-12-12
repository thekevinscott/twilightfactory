import * as gh from 'twilight-gh';
import { database } from './dirsql.js';
import { git, lines } from './train-refs.js';

// How often pull requests break trains (#2817), from the trains' finished runs in tf's copy of every run (#2827) and the
// train merges in git.

export interface TrainBreaks {
  hours: number;
  rode: number;
  culprits: number;
  failed: number;
}

const HOURS = 24;
const RIDER = /^(?:Train|Fix train): pull request #(?<number>\d+)/;
const REGULAR = /^train(?:-\d+)?$/;
// More merges than any train holds; the walk stops at the first commit that isn't one.
const MOST_RIDERS = 200;

// tf builds every train in this checkout, so its heads are here even once their branches are gone.
const readRiders = async (cwd: string, sha: string): Promise<number[]> => {
  const subjects = lines(await git(cwd, 'log', '--first-parent', `-n${MOST_RIDERS}`, '--format=%s', sha));
  const riders: number[] = [];
  for (const subject of subjects) {
    const number = subject.match(RIDER)?.groups?.number;
    if (!number) {
      break;
    }
    riders.push(Number(number));
  }
  return riders;
};

// A commit's history never changes, so each train's riders come from git once, not on every tick (#3697).
const known = new Map<string, Promise<number[]>>();

const ridersOf = (cwd: string, sha: string) => {
  const key = `${cwd}\0${sha}`;
  let riders = known.get(key);
  if (!riders) {
    riders = readRiders(cwd, sha);
    known.set(key, riders);
    riders.catch(() => known.delete(key));
  }
  return riders.catch((): number[] => []);
};

// Cancelled and skipped runs never tested, and a feeder's own run of the workflow skips every job, so its branch leaves it out.
const finishedTrainRuns = async (cwd: string, since: number) => {
  const rows = (await database(cwd).query(
    "SELECT branch, sha, conclusion, created FROM runs WHERE workflow = ? AND status = 'completed' AND conclusion IN ('success', 'failure', 'timed_out')",
    [gh.TRAIN_WORKFLOW],
  )) as { branch: string | null; sha: string | null; conclusion: string; created: string | null }[];
  return rows.filter(row => gh.isTrainBranch(row.branch ?? '') && row.sha && Date.parse(row.created ?? '') >= since);
};

export const trainBreaks = async (cwd: string, now = Date.now()): Promise<TrainBreaks> => {
  const runs = await finishedTrainRuns(cwd, now - HOURS * 3_600_000);
  const rode = new Set<number>();
  const culprits = new Set<number>();
  let failed = 0;
  for (const run of runs) {
    const riders = await ridersOf(cwd, run.sha ?? '');
    for (const rider of riders) {
      rode.add(rider);
    }
    if (run.conclusion === 'success') {
      continue;
    }
    if (REGULAR.test(run.branch ?? '')) {
      failed += 1;
    }
    if (riders.length === 1) {
      culprits.add(riders[0] as number);
    }
  }
  return { hours: HOURS, rode: rode.size, culprits: culprits.size, failed };
};

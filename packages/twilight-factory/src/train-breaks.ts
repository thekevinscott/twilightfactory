import * as gh from 'twilight-gh';
import { git, lines } from './train-refs.js';

// How often pull requests break trains (#2817), from the trains' finished runs as gh's watch read them and the train
// merges in git.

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
const ridersOf = async (cwd: string, sha: string): Promise<number[]> => {
  const subjects = await git(cwd, 'log', '--first-parent', `-n${MOST_RIDERS}`, '--format=%s', sha).then(lines, () => []);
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

export const trainBreaks = async (cwd: string, finished: gh.FinishedTrainRun[], now = Date.now()): Promise<TrainBreaks> => {
  const since = now - HOURS * 3_600_000;
  const runs = finished.filter(run => Date.parse(run.createdAt) >= since && gh.tested(run));
  const rode = new Set<number>();
  const culprits = new Set<number>();
  let failed = 0;
  for (const run of runs) {
    const riders = await ridersOf(cwd, run.headSha);
    for (const rider of riders) {
      rode.add(rider);
    }
    if (!gh.isRed(run)) {
      continue;
    }
    if (REGULAR.test(run.headBranch)) {
      failed += 1;
    }
    if (riders.length === 1) {
      culprits.add(riders[0] as number);
    }
  }
  return { hours: HOURS, rode: rode.size, culprits: culprits.size, failed };
};

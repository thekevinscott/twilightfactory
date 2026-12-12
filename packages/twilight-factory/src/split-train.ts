import { type GitHub, fetchBranch, git, splitBranches, splitTrain, startFixTrain } from './fix-train.js';
import type { Origin } from './train-lineage.js';

// The main commit a train was built on: the first parent of its oldest merge that main lacks. A merged pull request
// may carry a newer main of its own, so merge-base with main would name that instead. Main itself when none is found.
const baseOf = async (cwd: string, branch: string, head: string) => {
  const main = await fetchBranch(cwd, 'main');
  await fetchBranch(cwd, branch).catch(() => undefined);
  const [oldest] = (await git(cwd, 'rev-list', '--first-parent', '--reverse', head, '--not', main).catch(() => '')).split('\n');
  return oldest ? git(cwd, 'rev-parse', `${oldest}^1`).catch(() => main) : main;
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
  const onto = await baseOf(cwd, failed.branch, failed.headSha);
  let started = false;
  for (const [index, half] of splitTrain(pulls).entries()) {
    if (half.length > 0) {
      started = (await startFixTrain(cwd, github, repo, names[index] ?? '', half, branches, onError, origin, onto)) || started;
    }
  }
  return started;
};

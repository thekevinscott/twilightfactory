import * as gh from 'twilight-gh';
import { loadConfig } from '../config.js';
import { type GitHub, git } from './action.js';

// Trains, splits and forks carry their members' changes, so only the pull request that makes a change asks (#2774).
const BATCH_BRANCH = /^(?:train|train-.*|split-.*|fork-.*)$/;

// Read before the push, from what the remote branch lacks; merges are skipped so main's own package changes don't ask.
export const changesPackages = async (dir: string, branch: string) => {
  if (BATCH_BRANCH.test(branch)) {
    return false;
  }
  const remote = await git(dir, 'rev-parse', '-q', '--verify', `refs/remotes/origin/${branch}`).catch(() => 'origin/main');
  const commits = await git(dir, 'log', '--no-merges', '--format=%H', `${remote}..HEAD`, '^origin/main', '--', ':(glob)**/package.json').catch(() => '');
  return commits.trim() !== '';
};

// A refused request must not undo a delivery that already pushed.
export const askPackageReview = async (github: GitHub, repo: string, cwd: string, number: number) => {
  const reviewers = (await loadConfig(cwd).catch(() => undefined))?.package_reviewers ?? [];
  if (reviewers.length > 0) {
    await gh.requestReview(github, repo, number, reviewers).catch(() => undefined);
  }
};

import * as gh from 'twilight-gh';
import { culpritBranch, FIX_TRAIN_GLOBS, git, isFixTrainBranch, TRAIN_WORKFLOW } from './fix-train.js';
import { type Origin, recordTrain } from './train-lineage.js';

// A lone culprit is held on `culprit-<N>` (#2580) at the train head that failed, with no pull request, so nothing tests that head
// again and the rest ride without it. Its agent's push empties the branch and tf deletes it (#1961). So does main moving
// on: an agent that found only flaky specs pushes nothing, and the culprit rides again on the newer main (#1992).

type GitHub = ReturnType<typeof gh.client>;
type Members = (ref: string) => Promise<number[]>;

const REMOTE = 'refs/remotes/origin/';
const MAIN = `${REMOTE}main`;

const onMain = async (cwd: string, ref: string) => {
  try {
    await git(cwd, 'merge-base', '--is-ancestor', MAIN, ref);
    return true;
  } catch {
    return false;
  }
};

const holding = async (cwd: string, ref: string, members: Members) => (await onMain(cwd, ref)) && (await members(ref)).length > 0;

export const holdCulprit = async (
  cwd: string,
  pull: { number: number; head: string },
  failed: { number: number; headSha: string },
  run: number | undefined,
) => {
  const branch = culpritBranch(pull.number);
  await git(cwd, 'push', '-q', '--force', 'origin', `${failed.headSha}:refs/heads/${branch}`);
  const origin: Origin = {
    kind: 'culprit',
    trigger: 'hold',
    parentSha: failed.headSha,
    parentPullRequest: failed.number,
    ...(run === undefined ? {} : { parentRun: run }),
  };
  recordTrain(cwd, branch, null, origin, { sha: failed.headSha, base: null, members: [{ pull_request: pull.number, head: pull.head }], leftOut: [] });
};

// The fix-train branches with no open pull request. Reads origin's refs as last fetched; the caller fetches.
export const heldBranches = async (cwd: string, opened: Set<string>): Promise<string[]> => {
  const refs = await git(cwd, 'for-each-ref', '--format=%(refname)', ...FIX_TRAIN_GLOBS.map(glob => `${REMOTE}${glob}`));
  return (refs ? refs.split('\n') : []).map(ref => ref.slice(REMOTE.length)).filter(branch => isFixTrainBranch(branch) && !opened.has(branch));
};

export const releaseHeld = async (cwd: string, branches: string[], members: Members) => {
  for (const branch of branches) {
    if (!(await holding(cwd, `${REMOTE}${branch}`, members))) {
      await git(cwd, 'push', '-q', 'origin', '--delete', branch);
    }
  }
};

// A held culprit stays the culprit, with the failed run, until its agent pushes or main moves on.
export const heldCulprits = async (cwd: string, github: GitHub, repo: string, branches: string[], members: Members, onOldMain = false) => {
  const culprits = new Map<number, gh.Run>();
  for (const branch of branches) {
    const ref = `${REMOTE}${branch}`;
    const pulls = await members(ref);
    const [only] = pulls;
    if (pulls.length !== 1 || only === undefined || !(onOldMain || (await onMain(cwd, ref)))) {
      continue;
    }
    const run = await gh.headRun(github, repo, await git(cwd, 'rev-parse', ref), TRAIN_WORKFLOW);
    if (run?.status === 'completed' && gh.isRed(run)) {
      culprits.set(only, run);
    }
  }
  return culprits;
};

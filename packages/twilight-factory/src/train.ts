// biome-ignore-all lint/style/noExcessiveLinesPerFile: main's file sat at 302 lines before CSS joined the hook; splitting it is its own change.
import { execFile } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import * as gh from 'twilight-gh';
import { type Feeder, type Train, trainState } from 'twilight-train-machine';
import { type Config, loadConfig } from './config.js';
import { buildFixTrain, FIX_TRAIN_PREFIX, type FixTrainInput, fixTrainState, identity, splitFailedTrain } from './fix-train.js';
import { heldBranches, heldCulprits, holdCulprit, releaseHeld } from './held-culprit.js';
import { regularTrainPulls } from './train-suspects.js';

// One tick of the train machine under merge = "train" (packages/state-machines/train/README.md).

type GitHub = ReturnType<typeof gh.client>;

export const TRAIN_BRANCH = 'train';
// The check train-tests.yml reports on a train's pull request, which main's ruleset requires under trains.
export const TRAIN_CHECK = 'Train tests';
export const MAIN = 'refs/remotes/origin/main';
const TRAIN = `refs/remotes/origin/${TRAIN_BRANCH}`;

const git = async (cwd: string, ...args: string[]) =>
  (await promisify(execFile)('git', args, { cwd, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })).stdout.trim();

const lines = (text: string) => (text ? text.split('\n') : []);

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

interface Pull extends Feeder {
  number: number;
  // Its head branch, recorded in its train merge so tf throughput can name its issue (#1937).
  branch: string;
}

// Main, train and the fix trains in one fetch, so a deleted fix train drops out of the suspects; then the open heads.
const fetchRefs = async (cwd: string, pulls: number[]) => {
  await git(cwd, 'fetch', '-q', '--prune', 'origin', `+refs/heads/main:${MAIN}`, `+refs/heads/${TRAIN_BRANCH}*:${TRAIN}*`);
  if (pulls.length > 0) {
    await git(cwd, 'fetch', '-q', 'origin', ...pulls.map(number => `refs/pull/${number}/head`));
  }
};

const isTrainHead = (head: string) => head === TRAIN_BRANCH || head.startsWith(FIX_TRAIN_PREFIX);

export const isFeeder = (pull: Pick<gh.OpenPull, 'base' | 'draft' | 'head'>) => pull.base === 'main' && !pull.draft && !isTrainHead(pull.head);

export const isTrain = (pull: gh.OpenPull) => pull.base === 'main' && isTrainHead(pull.head);

// The feeder heads merged into train since main: the second parent of each merge on train's own line.
const riders = async (cwd: string): Promise<string[]> => {
  const merges = lines(await git(cwd, 'rev-list', '--first-parent', '--merges', TRAIN, '--not', MAIN));
  return Promise.all(merges.map(merge => git(cwd, 'rev-parse', `${merge}^2`)));
};

const LEFT_OUT = "Left out, as they don't merge cleanly:";

export const leftOutHeads = (body: string): string[] => {
  const at = body.indexOf(LEFT_OUT);
  return at === -1 ? [] : [...body.slice(at).matchAll(/\b[0-9a-f]{40}\b/g)].map(([sha]) => sha);
};

const trainBody = (merged: Pull[], leftOut: Pull[]) => {
  const list = (pulls: Pull[]) => pulls.map(({ number, head }) => `- #${number} at ${head}`);
  return [
    'A train: main with these pull requests merged in. It lands them together once its tests pass.',
    ['Riders:', ...list(merged)].join('\n'),
    ...(leftOut.length > 0 ? [[LEFT_OUT, ...list(leftOut)].join('\n')] : []),
  ].join('\n\n');
};

const ciOf = (run: gh.Run | null): Train['ci'] => {
  if (run?.status !== 'completed') {
    return 'pending';
  }
  return run.conclusion === 'success' ? 'success' : 'failure';
};

interface Context {
  cwd: string;
  github: GitHub;
  repo: string;
}

// Merges each candidate's head onto main with --no-ff; a head that doesn't merge cleanly is aborted and left out.
const build = async ({ cwd, github, repo }: Context, candidates: Pull[], open: gh.OpenPull | undefined) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tf-train-'));
  await git(cwd, 'worktree', 'add', '-q', '--detach', dir, MAIN);
  const merged: Pull[] = [];
  const leftOut: Pull[] = [];
  try {
    const as = await identity(dir);
    for (const pull of candidates) {
      const failure = await git(dir, ...as, 'merge', '-q', '--no-ff', '-m', `Train: pull request #${pull.number} from ${pull.branch}`, pull.head).then(
        () => undefined,
        (error: unknown) => error,
      );
      if (failure === undefined) {
        merged.push(pull);
        continue;
      }
      // Anything but a conflict, such as a signer that can't sign, would leave every pull request out and the train empty (#1905).
      const conflicted = (await git(dir, 'ls-files', '--unmerged')) !== '';
      await git(dir, 'merge', '--abort').catch(() => undefined);
      if (!conflicted) {
        throw failure;
      }
      leftOut.push(pull);
    }
    await git(dir, 'push', '-q', '--force', 'origin', `HEAD:refs/heads/${TRAIN_BRANCH}`);
  } finally {
    await git(cwd, 'worktree', 'remove', '--force', dir);
  }
  const body = trainBody(merged, leftOut);
  if (open) {
    await gh.updatePullRequestBody(github, repo, open.number, body);
  } else {
    // GitHub refuses a pull request with nothing to merge, as when every candidate was left out.
    const opened = await gh.openPullRequest(github, repo, { head: TRAIN_BRANCH, base: 'main', title: 'Train', body }).catch((error: { status?: number }) => {
      if (error.status === 422) {
        return null;
      }
      throw error;
    });
    if (!opened) {
      return;
    }
    await gh.enableAutoMerge(github, { nodeId: opened.nodeId, draft: false });
  }
  // tests.yml runs only on dispatch, and the train PR's check needs a run on train's new head.
  await gh.startRun(github, repo, 'plain', TRAIN_BRANCH);
};

// tf dispatches tests.yml on train; a fix train's runs come from train-tests.yml on its pull request.
export const workflowOf = (head: string) => (head === TRAIN_BRANCH ? gh.WORKFLOW : 'train-tests.yml');

export const runOf = (run: gh.Run | null): FixTrainInput['run'] => {
  if (run === null) {
    return 'none';
  }
  if (run.status !== 'completed') {
    return 'running';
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

// A fix train is split or rebuilt as fixTrainState decides. One whose members all left, as a culprit's push does, is
// deleted, which closes its pull request and lets them ride again.
const tickFixTrain = async ({ cwd, github, repo }: Context, open: gh.OpenPull, listed: gh.OpenPull[]) => {
  const ref = `refs/remotes/origin/${open.head}`;
  if (!(await hasRef(cwd, ref))) {
    return;
  }
  const pulls = await membersOf(cwd, ref, listed);
  if (pulls.length === 0) {
    await git(cwd, 'push', '-q', 'origin', '--delete', open.head);
    return;
  }
  const run = runOf(await gh.headRun(github, repo, open.headSha, workflowOf(open.head)));
  const state = fixTrainState({ pulls, current: await isAncestor(cwd, MAIN, ref), run });
  if (state === 'REBUILD') {
    await buildFixTrain(cwd, pulls);
  }
  if (state === 'SPLIT') {
    await splitFailedTrain(cwd, github, repo, pulls);
  }
};

// The pull request alone in a failed train or fix train tested on the current main, with that run; fixTrainState's
// CULPRIT. The pull-request machine sends it back to its agent (#1805).
export const trainCulprits = async ({ cwd, github, repo }: Context): Promise<Map<number, gh.Run>> => {
  const pulls = await gh.openPulls(github, repo);
  const trains = pulls.filter(isTrain);
  const culprits = new Map<number, gh.Run>();
  const listed = pulls.filter(isFeeder);
  await fetchRefs(
    cwd,
    listed.map(({ number }) => number),
  );
  for (const open of trains) {
    const ref = `refs/remotes/origin/${open.head}`;
    if (!(await hasRef(cwd, ref))) {
      continue;
    }
    const members = await membersOf(cwd, ref, listed);
    const [only] = members;
    if (members.length !== 1 || only === undefined) {
      continue;
    }
    const run = await gh.headRun(github, repo, open.headSha, workflowOf(open.head));
    if (run && fixTrainState({ pulls: members, current: await isAncestor(cwd, MAIN, ref), run: runOf(run) }) === 'CULPRIT') {
      culprits.set(only, run);
    }
  }
  const held = await heldBranches(cwd, new Set(trains.map(({ head }) => head)));
  const members = (ref: string) => membersOf(cwd, ref, listed);
  return new Map([...culprits, ...(await heldCulprits(cwd, github, repo, held, members))]);
};

export interface TrainTick extends Context {
  config?: () => Promise<Config>;
  // A failure to set up main's train rules, reported without stopping the tick.
  onRulesError?: (error: unknown) => void;
}

export const trainTick = async ({ cwd, github, repo, config = () => loadConfig(cwd), onRulesError = () => undefined }: TrainTick): Promise<void> => {
  // A broken config leaves tf on the default, merging into main.
  if ((await config().catch(() => undefined))?.merge !== 'train') {
    return;
  }
  // Without the rules, a pull request can land on main beside the train (#1877).
  await gh.setUpTrainRules(github, repo, TRAIN_CHECK).catch(onRulesError);
  const pulls = await gh.openPulls(github, repo);
  const open = pulls.find(pull => pull.head === TRAIN_BRANCH && pull.base === 'main');
  const listed = pulls.filter(isFeeder);
  await fetchRefs(
    cwd,
    listed.map(({ number }) => number),
  );
  const regular = new Set(
    await regularTrainPulls(
      cwd,
      listed.map(({ number, headSha }) => ({ number, head: headSha })),
    ),
  );
  const { conflicting } = await gh.mergeStates(github, repo);
  const feeders: Pull[] = await Promise.all(
    listed
      .filter(({ number }) => regular.has(number))
      .map(async ({ number, head, headSha }) => ({
        number,
        branch: head,
        head: headSha,
        merged: await isAncestor(cwd, headSha, MAIN),
        conflicting: conflicting.has(number),
      })),
  );
  const train = open && (await hasRef(cwd, TRAIN)) ? await trainOf({ cwd, github, repo }, open) : null;
  const state = trainState({ feeders, train });
  if (state === 'BUILD') {
    const candidates = feeders.filter(f => !(f.merged || f.conflicting)).toSorted((a, b) => a.number - b.number);
    await build({ cwd, github, repo }, candidates, open);
  }
  if (state === 'AUTO_MERGE' && open) {
    await gh.enableAutoMerge(github, { nodeId: open.nodeId, draft: open.draft });
  }
  // The train machine waits on a failed train that nothing changed; its riders leave it, so the next tick rebuilds it.
  if (state === 'WAIT' && open && train?.ci === 'failure' && !train.behind) {
    await unloadFailedTrain({ cwd, github, repo }, open.headSha, train.riders, listed);
  }
  const fixTrains = pulls.filter(pull => isTrain(pull) && pull.head !== TRAIN_BRANCH);
  for (const pull of fixTrains) {
    await tickFixTrain({ cwd, github, repo }, pull, listed);
  }
  const held = await heldBranches(cwd, new Set(fixTrains.map(({ head }) => head)));
  await releaseHeld(cwd, held, ref => membersOf(cwd, ref, listed));
};

// Several riders split into two fix trains; a lone one, the culprit, is held at the failed head.
const unloadFailedTrain = async ({ cwd, github, repo }: Context, failed: string, onTrain: string[], listed: gh.OpenPull[]) => {
  const riding = new Set(onTrain);
  const onBoard = listed.filter(({ headSha }) => riding.has(headSha)).map(({ number }) => number);
  const [only] = onBoard;
  if (onBoard.length === 1 && only !== undefined) {
    await holdCulprit(cwd, only, failed);
  } else if (onBoard.length > 1) {
    await splitFailedTrain(cwd, github, repo, onBoard);
  }
};

// The body is read only when the machine reaches it: a failed, current train with auto-merge on.
const trainOf = async ({ cwd, github, repo }: Context, open: gh.OpenPull): Promise<Train> => {
  const ci = ciOf(await gh.headRun(github, repo, open.headSha));
  const behind = !(await isAncestor(cwd, MAIN, TRAIN));
  const needsBody = ci === 'failure' && !behind && open.autoMerge;
  return {
    ci,
    behind,
    autoMerge: open.autoMerge,
    riders: await riders(cwd),
    leftOut: needsBody ? leftOutHeads((await gh.pullRequestBody(github, repo, open.number)).body) : [],
  };
};

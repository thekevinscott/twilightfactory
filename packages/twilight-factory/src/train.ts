import { execFile } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import * as gh from 'twilight-gh';
import { type Feeder, type Train, trainState } from 'twilight-train-machine';
import { type Config, loadConfig } from './config.js';
import { FIX_TRAIN_PREFIX, identity } from './fix-train.js';
import { regularTrainPulls } from './train-suspects.js';

// One tick of the train machine under merge = "train" (packages/state-machines/train/README.md).

type GitHub = ReturnType<typeof gh.client>;

export const TRAIN_BRANCH = 'train';
const MAIN = 'refs/remotes/origin/main';
const TRAIN = `refs/remotes/origin/${TRAIN_BRANCH}`;

const git = async (cwd: string, ...args: string[]) =>
  (await promisify(execFile)('git', args, { cwd, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })).stdout.trim();

const lines = (text: string) => (text ? text.split('\n') : []);

const isAncestor = (cwd: string, ancestor: string, descendant: string) =>
  git(cwd, 'merge-base', '--is-ancestor', ancestor, descendant).then(
    () => true,
    () => false,
  );

const hasRef = (cwd: string, ref: string) =>
  git(cwd, 'rev-parse', '--verify', '-q', ref).then(
    () => true,
    () => false,
  );

interface Pull extends Feeder {
  number: number;
}

// Main, train and the fix trains in one fetch, so a deleted fix train drops out of the suspects; then the open heads.
const fetchRefs = async (cwd: string, pulls: number[]) => {
  await git(cwd, 'fetch', '-q', '--prune', 'origin', `+refs/heads/main:${MAIN}`, `+refs/heads/${TRAIN_BRANCH}*:${TRAIN}*`);
  if (pulls.length > 0) {
    await git(cwd, 'fetch', '-q', 'origin', ...pulls.map(number => `refs/pull/${number}/head`));
  }
};

const isFeeder = (pull: gh.OpenPull) => pull.base === 'main' && !pull.draft && pull.head !== TRAIN_BRANCH && !pull.head.startsWith(FIX_TRAIN_PREFIX);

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
      const clean = await git(dir, ...as, 'merge', '-q', '--no-ff', '-m', `Train: pull request #${pull.number}`, pull.head).then(
        () => true,
        () => false,
      );
      if (clean) {
        merged.push(pull);
      } else {
        await git(dir, 'merge', '--abort').catch(() => undefined);
        leftOut.push(pull);
      }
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

export interface TrainTick extends Context {
  config?: () => Promise<Config>;
}

export const trainTick = async ({ cwd, github, repo, config = () => loadConfig(cwd) }: TrainTick): Promise<void> => {
  // A broken config leaves tf on the default, merging into main.
  if ((await config().catch(() => undefined))?.merge !== 'train') {
    return;
  }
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
      .map(async ({ number, headSha }) => ({
        number,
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

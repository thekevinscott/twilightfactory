import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as gh from 'twilight-gh';
import { type Feeder, type Train, type TrainState, trainState } from 'twilight-train-machine';
import { storedHeadRun, storedMainPasses } from './actions-runs.js';
import { type Config, loadConfig, timing } from './config.js';
import { storedMergeStates } from './merge-states.js';
import { buildFixTrain, fixTrainState, forkBranch, identity, nextTrainBranch, relistRebuilt, startFixTrain, TRAIN_WORKFLOW } from './fix-train.js';
import { fixTrainInput } from './fix-train-input.js';
import { splitFailedTrain } from './split-train.js';
import { heldBranches, heldCulprits, holdCulprit, releaseHeld } from './held-culprit.js';
import { fetchRefs, git, hasRef, isAncestor, isFeeder, isTrain, lines, MAIN, membersOf, TRAIN, TRAIN_BRANCH, TRAIN_CHECK } from './train-refs.js';
import { kindOf, type Origin, recordTrain } from './train-lineage.js';
import { regularTrainPulls } from './train-suspects.js';
import { copyRulesets, storedRulesets, writeRulesets } from './ruleset-files.js';
import { decided, forgetAll } from './machine-states.js';
import { askedPulls, dropTrainAsk, trainAsked } from './train-ask.js';
import { heldPulls } from './train-holder.js';
import { outsideTrainTick } from './train-tick-scope.js';

// One tick of the train machine under merge = "train" (packages/state-machines/train/README.md).
type GitHub = ReturnType<typeof gh.client>;

interface Pull extends Feeder {
  number: number;
  // Its head branch, recorded in its train merge so tf throughput can name its issue (#1937).
  branch: string;
}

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

type Built = Pick<Pull, 'number' | 'branch' | 'head'>;

const trainBody = (merged: Built[], leftOut: Built[]) => {
  const list = (pulls: Built[]) => pulls.map(({ number, head }) => `- #${number} at ${head}`);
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
  if (!gh.tested(run)) {
    return 'cancelled';
  }
  return run.conclusion === 'success' ? 'success' : 'failure';
};

interface Context {
  cwd: string;
  github: GitHub;
  repo: string;
  // A fix train GitHub gave no pull request, reported without stopping the tick (#2389).
  onFixTrainError?: (error: Error) => void;
}

// Whether GitHub closes a pull request whose head is pushed to equal its base is unconfirmed; left open, it would have
// nothing to test and hold back the next train (#2065). A failed train rebuilt with the next batch gets a new pull
// request, so the failed one's splits are named after it alone (#3510); the old one closes before the push, so it starts
// no run on the new head. A cancelled, conflicting or forked train is the same batch tested again and keeps its own, as
// does one that merged nothing but left heads out: its body records them, so the next tick doesn't rebuild (#2053).
const retire = async ({ github, repo }: Context, open: gh.OpenPull, renew: boolean, empty: boolean) => {
  if (empty) {
    await gh.closePullRequest(github, repo, open.number, 'Closed: nothing is left on this train. The next pull request starts a new one.');
  } else if (renew) {
    await gh.closePullRequest(github, repo, open.number, 'Closed: this train failed, and tf rebuilt it with the next batch as a new pull request.');
  }
};

const renews = (failed: boolean, merged: Built[]) => failed && merged.length > 0;

// Merges each candidate's head onto main with --no-ff; a head that doesn't merge cleanly is aborted and left out.
const build = async ({ cwd, github, repo }: Context, candidates: Built[], open: gh.OpenPull | undefined, failed = false) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tf-train-'));
  await git(cwd, 'worktree', 'add', '-q', '--detach', dir, MAIN);
  const merged: Built[] = [];
  const leftOut: Built[] = [];
  let empty = false;
  let renew = false;
  let sha = '';
  let base = '';
  try {
    const as = await identity(dir);
    base = await git(dir, 'rev-parse', 'HEAD');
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
    empty = merged.length === 0 && leftOut.length === 0;
    renew = renews(failed, merged);
    if (open) {
      await retire({ cwd, github, repo }, open, renew, empty);
    }
    await git(dir, 'push', '-q', '--force', 'origin', `HEAD:refs/heads/${TRAIN_BRANCH}`);
    sha = await git(dir, 'rev-parse', 'HEAD');
  } finally {
    await git(cwd, 'worktree', 'remove', '--force', dir);
  }
  if (open && empty) {
    return;
  }
  const body = trainBody(merged, leftOut);
  const members = (pulls: Built[]) => pulls.map(({ number, head }) => ({ pull_request: number, head }));
  const record = (number: number) =>
    recordTrain(cwd, TRAIN_BRANCH, number, open ? { kind: 'regular', trigger: 'rebuild', parentSha: open.headSha } : { kind: 'regular', trigger: 'build' }, {
      sha,
      base,
      members: members(merged),
      leftOut: members(leftOut),
    });
  if (open && !renew) {
    await gh.updatePullRequestBody(github, repo, open.number, body);
    record(open.number);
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
    record(opened.number);
    await gh.enableAutoMerge(github, { nodeId: opened.nodeId, draft: false });
  }
};

const branchesOf = (pulls: gh.OpenPull[]) => new Map(pulls.map(({ number, head }) => [number, head]));

// A fix train is split or rebuilt as fixTrainState decides. One whose members all left, as a culprit's push does, is
// deleted, which closes its pull request and lets them ride again. Returns whether it started a train run.
const tickFixTrain = async (
  context: Context,
  open: gh.OpenPull,
  listed: gh.OpenPull[],
  headRun: gh.Run | null,
  runnersFull: boolean,
  conflicting: Set<number>,
) => {
  const { cwd, github, repo, onFixTrainError = () => undefined } = context;
  const ref = `refs/remotes/origin/${open.head}`;
  if (!(await hasRef(cwd, ref))) {
    return false;
  }
  const pulls = await membersOf(cwd, ref, listed);
  if (pulls.length === 0) {
    await git(cwd, 'push', '-q', 'origin', '--delete', open.head);
    return false;
  }
  const { input } = await fixTrainInput(cwd, github, repo, ref, pulls, open.headSha, headRun, conflicting.has(open.number));
  const state = fixTrainState({ ...input, runnersFull });
  decided('fix-train', open.head, state, { pullRequest: open.number, ...input, runnersFull });
  if (state !== 'REBUILD' && state !== 'SPLIT') {
    return false;
  }
  // A rebuild keeps this branch and its pull request (#2230). A split goes to new branches, one per half, and this one
  // goes, or it would keep its old head and split again every tick (#2389).
  if (state === 'REBUILD') {
    const built = await buildFixTrain(cwd, pulls, open.head, branchesOf(listed));
    recordTrain(cwd, open.head, open.number, { kind: kindOf(open.head), trigger: 'rebuild', parentSha: open.headSha }, built);
    await relistRebuilt(
      github,
      repo,
      open.number,
      open.head,
      built.members.map(({ pull_request }) => pull_request),
    );
    return true;
  }
  const failed = { branch: open.head, number: open.number, headSha: open.headSha };
  const started = await splitFailedTrain(cwd, github, repo, failed, pulls, branchesOf(listed), onFixTrainError, headRun?.id);
  await git(cwd, 'push', '-q', 'origin', '--delete', open.head);
  return started;
};

// Returns whether one started a train run: then the runners hold no more this tick (#2330).
const tickFixTrains = async (
  context: Context,
  fixTrains: gh.OpenPull[],
  dropped: Set<string>,
  listed: gh.OpenPull[],
  runs: Map<number, gh.Run | null>,
  conflicting: Set<number>,
  frozen: (branch: string) => boolean,
) => {
  let started = false;
  for (const pull of fixTrains) {
    if (dropped.has(pull.head)) {
      continue;
    }
    const ran = await tickFixTrain(context, pull, listed, runs.get(pull.number) ?? null, started || frozen(pull.head), conflicting);
    started ||= ran;
  }
  return started;
};

// Each open train's run on its head, read once per tick from tf's copy of the runs (#3387). A head the copy has no run
// for yet, such as one just pushed or one tf started on before the copy filled, is read from GitHub.
const trainHeadRun = async ({ cwd, github, repo }: Context, sha: string) =>
  (await storedHeadRun(cwd, sha, TRAIN_WORKFLOW)) ?? (await gh.headRun(github, repo, sha, TRAIN_WORKFLOW));

const headRuns = async (context: Context, trains: gh.OpenPull[]) =>
  new Map(await Promise.all(trains.map(async ({ number, headSha }) => [number, await trainHeadRun(context, headSha)] as const)));

// The lone pull request of a failed train tested on the current main, with that run: the culprit, sent to its agent (#1805).
// The agent's task reads it again when the agent starts, after main may have moved on, so it takes `onOldMain` (#2211).
export const trainCulprits = async ({ cwd, github, repo }: Context, { onOldMain = false } = {}): Promise<Map<number, gh.Run>> => {
  const pulls = await gh.openPulls(github, repo);
  const trains = pulls.filter(isTrain);
  const culprits = new Map<number, gh.Run>();
  const openFeeders = pulls.filter(isFeeder);
  const fetched = await fetchRefs(
    cwd,
    openFeeders.map(({ number }) => number),
  );
  const listed = openFeeders.filter(({ number }) => fetched.has(number));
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
    const { input, run } = await fixTrainInput(cwd, github, repo, ref, members, open.headSha);
    if (run && fixTrainState(onOldMain ? { ...input, current: true } : input) === 'CULPRIT') {
      culprits.set(only, run);
    }
  }
  const held = await heldBranches(cwd, new Set(trains.map(({ head }) => head)));
  const members = (ref: string) => membersOf(cwd, ref, listed);
  return new Map([...culprits, ...(await heldCulprits(cwd, github, repo, held, members, onOldMain))]);
};

// Main's rules from tf's copy of the rulesets (#3398). The tick that starts the copy waits for its first poll, so the
// rules are set before the first train; a later tick with no copy yet skips them. What tf writes goes into the copy at
// once, so the next tick doesn't write it again before the copy's next poll.
const setUpRules = async (cwd: string, github: GitHub, repo: string) => {
  await outsideTrainTick(async () => copyRulesets(cwd, github, repo, (await timing(cwd)).poll));
  const rulesets = await storedRulesets(cwd);
  if (rulesets === undefined) {
    return;
  }
  const written = await gh.setUpTrainRules(github, repo, TRAIN_CHECK, rulesets);
  if (written !== undefined) {
    writeRulesets(cwd, [...rulesets.filter(({ id }) => id !== written.id), written]);
  }
};

export interface TrainTick extends Context {
  config?: () => Promise<Config>;
  // A failure to set up main's train rules, reported without stopping the tick.
  onRulesError?: (error: unknown) => void;
}

export const trainTick = async ({
  cwd,
  github,
  repo,
  config = () => loadConfig(cwd),
  onRulesError = () => undefined,
  onFixTrainError,
}: TrainTick): Promise<void> => {
  const context = { cwd, github, repo, ...(onFixTrainError ? { onFixTrainError } : {}) };
  // A broken config leaves tf on the default, merging into main.
  if ((await config().catch(() => undefined))?.merge !== 'train') {
    return;
  }
  // Without the rules, a pull request can land on main beside the train (#1877).
  await setUpRules(cwd, github, repo).catch(onRulesError);
  const pulls = await gh.openPulls(github, repo);
  const open = pulls.find(pull => pull.head === TRAIN_BRANCH && pull.base === 'main');
  const openFeeders = pulls.filter(isFeeder);
  const fetched = await fetchRefs(
    cwd,
    openFeeders.map(({ number }) => number),
  );
  const listed = openFeeders.filter(({ number }) => fetched.has(number));
  const fixTrains = pulls.filter(pull => isTrain(pull) && pull.head !== TRAIN_BRANCH);
  const runs = await headRuns({ cwd, github, repo }, pulls.filter(isTrain));
  // A run that waits for a runner means the runners are full, whatever their limit in this repository. A run started
  // this tick has no runner yet either, so a tick starts at most one action's runs (#2330).
  let runnersFull = [...runs.values()].some(run => run !== null && gh.waitingForRunner(run));
  // From tf's copy, which gh's poll keeps (#3400). Until its first poll no feeder is known to merge cleanly, so no
  // train is built.
  const states = await storedMergeStates(cwd, new Map(pulls.map(({ number, headSha }) => [number, headSha])));
  if (!states) {
    return;
  }
  const { conflicting } = states;
  // Released before the build, so a culprit freed by main moving on rides the train rebuilt for that main.
  await releaseHeld(cwd, await heldBranches(cwd, new Set(fixTrains.map(({ head }) => head))), ref => membersOf(cwd, ref, listed));
  const { fixerBranches, fixerForks, failing, dropped } = await mainFailing(context, pulls, listed, runs);
  const forked = await forkFixers(context, open, listed, conflicting, fixerBranches, runnersFull);
  runnersFull ||= forked.size > 0;
  // While main fails, only the fixer's fork may start a train run: anything else would be built on the failing main (#3542).
  const frozen = (branch: string) => runnersFull || holds(failing, fixerForks, branch);
  // Also before the build: a fix train its culprit's push emptied is deleted here, so that culprit rides this tick's train (#2051).
  const openFixTrains = new Set(fixTrains.filter(({ head }) => !dropped.has(head)).map(({ head }) => head));
  forgetAll('fix-train', branch => openFixTrains.has(branch));
  runnersFull ||= await tickFixTrains(context, fixTrains, dropped, listed, runs, conflicting, frozen);
  const regular = new Set(
    await regularTrainPulls(
      cwd,
      listed.map(({ number, headSha }) => ({ number, head: headSha })),
    ),
  );
  // A newer pull request that would conflict with an older one that keeps conflicting waits for it, as one that
  // conflicts with main does (#2844).
  const held = await heldPulls(
    cwd,
    listed.map(({ number, headSha }) => ({ number, head: headSha, conflicting: conflicting.has(number) })),
  );
  const feeders: Pull[] = await Promise.all(
    listed
      .filter(({ number }) => regular.has(number) && !forked.has(number))
      .map(async ({ number, head, headSha }) => ({
        number,
        branch: head,
        head: headSha,
        merged: await isAncestor(cwd, headSha, MAIN),
        conflicting: conflicting.has(number) || held.has(number),
        waited: Date.now() - Number(await git(cwd, 'log', '-1', '--format=%ct', headSha)) * 1000,
      })),
  );
  const train =
    open && (await hasRef(cwd, TRAIN)) ? await trainOf({ cwd, github, repo }, open, runs.get(open.number) ?? null, conflicting.has(open.number)) : null;
  const asked = await trainAsked(cwd);
  const input = { feeders, train, runnersFull: frozen(TRAIN_BRANCH), asked };
  const state = trainState(input);
  decided('train', 'train', state, input);
  await act(context, state, { feeders, train, open, listed, runnersFull: input.runnersFull, run: open ? runs.get(open.number)?.id : undefined });
  // An ask is kept only while the runners hold back the train it would start, so its picks outlive them (#2892).
  const unfull = asked && state === 'WAIT' ? trainState({ feeders, train, asked }) : 'WAIT';
  if (asked && unfull !== 'NEXT' && !(unfull === 'BUILD' && train === null)) {
    await dropTrainAsk(cwd);
  }
};

interface Read {
  feeders: Pull[];
  train: Train | null;
  open: gh.OpenPull | undefined;
  listed: gh.OpenPull[];
  runnersFull: boolean;
  run: number | undefined;
}

const act = async (context: Context, state: TrainState, { feeders, train, open, listed, runnersFull, run }: Read) => {
  if (state === 'BUILD') {
    const candidates = feeders.filter(f => !(f.merged || f.conflicting)).toSorted((a, b) => a.number - b.number);
    await build(context, train === null ? picksOf(candidates, await askedPulls(context.cwd)) : candidates, open, train?.ci === 'failure' && !train.conflicting);
  }
  if (state === 'NEXT' && train) {
    await startNextTrain(context, feeders, train.riders, await askedPulls(context.cwd), open?.number);
  }
  if (state === 'AUTO_MERGE' && open) {
    await gh.enableAutoMerge(context.github, { nodeId: open.nodeId, draft: open.draft });
  }
  if (state === 'WAIT' && open && train?.ci === 'failure') {
    await unloadFailedTrain(context, open, train.riders, listed, runnersFull, run);
  }
};

// With no train in flight, pull requests Kevin dropped on the system tab ride the new one alone; the rest wait for the
// next (#2892). Picks that no longer wait fall back to every candidate.
const picksOf = (candidates: Built[], picked: number[]) => {
  const chosen = new Set(picked);
  const kept = candidates.filter(({ number }) => chosen.has(number));
  return kept.length > 0 ? kept : candidates;
};

// The pull requests waiting behind a train in flight ride their own, on main, as a fix train does (#2217). Once it
// opens they count as suspects, so the regular train leaves them out until it lands or they leave it. Pull requests
// Kevin picked and dropped on the system tab ride it alone (#2872).
const startNextTrain = async (
  { cwd, github, repo, onFixTrainError = () => undefined }: Context,
  feeders: Pull[],
  onTrain: string[],
  picked: number[],
  beside: number | undefined,
) => {
  const riding = new Set(onTrain);
  const chosen = new Set(picked);
  const waiting = feeders.filter(f => !(f.merged || f.conflicting || riding.has(f.head)) && (chosen.size === 0 || chosen.has(f.number)));
  if (waiting.length === 0) {
    return;
  }
  const taken = lines(await git(cwd, 'for-each-ref', '--format=%(refname:lstrip=3)', 'refs/remotes/origin/train-*'));
  const origin: Origin = { kind: 'next', trigger: 'next', ...(beside === undefined ? {} : { beside }) };
  const branches = new Map(waiting.map(({ number, branch }) => [number, branch]));
  await startFixTrain(cwd, github, repo, nextTrainBranch(taken), [...branches.keys()], branches, onFixTrainError, origin);
};

// Kevin forks one pull request off the trains: it gets a fix train of its own on main, which lands it like any other,
// and a regular train carrying it is rebuilt without it, even mid-run, so neither train holds the other back (#2447).
export const forkTrain = async (context: Context, forked: number) => {
  const {
    cwd,
    github,
    repo,
    onFixTrainError = (error: Error) => {
      throw error;
    },
  } = context;
  const pulls = await gh.openPulls(github, repo);
  const pull = pulls.find(p => p.number === forked && isFeeder(p));
  if (!pull) {
    throw new Error(`#${forked} is not an open pull request into main`);
  }
  const openFeeders = pulls.filter(isFeeder);
  const fetched = await fetchRefs(
    cwd,
    openFeeders.map(({ number }) => number),
  );
  if (!fetched.has(forked)) {
    throw new Error(`#${forked} has no head to fetch`);
  }
  if (
    !(await startFixTrain(cwd, github, repo, forkBranch(forked), [forked], branchesOf([pull]), onFixTrainError, {
      kind: 'fork',
      trigger: 'fork',
    }))
  ) {
    return;
  }
  const open = pulls.find(p => p.head === TRAIN_BRANCH && p.base === 'main');
  if (!(open && (await hasRef(cwd, TRAIN)))) {
    return;
  }
  const riding = new Set(await riders(cwd));
  if (!riding.has(pull.headSha)) {
    return;
  }
  const others = openFeeders
    .filter(p => p.number !== forked && fetched.has(p.number) && riding.has(p.headSha))
    .map(({ number, head, headSha }) => ({ number, branch: head, head: headSha }))
    .toSorted((a, b) => a.number - b.number);
  await build(context, others, open);
};

// While main fails, a train built on the failing commit or a later one tests nothing useful: its run is cancelled, and
// a split of it is dropped so its pull requests rejoin one train once the fix lands (#3542). A train built before main
// broke runs on (#2462). Returns the dropped branches.
const stopSuspectTrains = async ({ cwd, github, repo }: Context, trains: gh.OpenPull[], runs: Map<number, gh.Run | null>, failing: string[]) => {
  const dropped = new Set<string>();
  for (const train of trains) {
    const ref = `refs/remotes/origin/${train.head}`;
    if (!(await hasRef(cwd, ref))) {
      continue;
    }
    const suspect = await Promise.all(failing.map(sha => isAncestor(cwd, sha, ref)));
    if (!suspect.some(Boolean)) {
      continue;
    }
    const run = runs.get(train.number);
    if (run && run.status !== 'completed') {
      await gh.cancelRun(github, repo, run.id);
    }
    if (train.head.startsWith('split-')) {
      await git(cwd, 'push', '-q', 'origin', '--delete', train.head);
      dropped.add(train.head);
    }
  }
  return dropped;
};

// A failed commit that a passed run on a later main came after no longer counts, though its fixer is still open (#3650).
const stillFailing = async (cwd: string, failed: string[]) => {
  if (failed.length === 0) {
    return failed;
  }
  const passes = await storedMainPasses(cwd).catch(() => []);
  const fixed = await Promise.all(failed.map(async sha => (await Promise.all(passes.map(pass => pass !== sha && isAncestor(cwd, sha, pass)))).some(Boolean)));
  return failed.filter((_, index) => !fixed[index]);
};

const holds = (failing: string[], fixerForks: Set<string>, branch: string) => failing.length > 0 && !fixerForks.has(branch);

// The open red issues' fixers and their forks, the commits main failed on, and the splits dropped for them (#3542).
const mainFailing = async (context: Context, pulls: gh.OpenPull[], listed: gh.OpenPull[], runs: Map<number, gh.Run | null>) => {
  const red = await gh.openRedCommits(context.github, context.repo);
  const fixerBranches = new Set(red.map(({ number }) => `issue-${number}`));
  const fixerForks = new Set(listed.filter(({ head }) => fixerBranches.has(head)).map(({ number }) => forkBranch(number)));
  const failing = await stillFailing(
    context.cwd,
    red.flatMap(({ sha }) => (sha ? [sha] : [])),
  );
  const suspects = pulls.filter(pull => isTrain(pull) && !fixerForks.has(pull.head));
  const dropped = failing.length > 0 ? await stopSuspectTrains(context, suspects, runs, failing) : new Set<string>();
  return { fixerBranches, fixerForks, failing, dropped };
};

// The fixer's pull request, from the branch of an open red issue, never rides or waits behind the regular train: it
// gets a fork of its own, tested alone and landed when its run passes, ahead of any other train run (#2465).
const forkFixers = async (
  context: Context,
  open: gh.OpenPull | undefined,
  listed: gh.OpenPull[],
  conflicting: Set<number>,
  branches: Set<string>,
  runnersFull: boolean,
) => {
  const { cwd, github, repo, onFixTrainError = () => undefined } = context;
  const forked = new Set<number>();
  if (runnersFull) {
    return forked;
  }
  const fixers = listed.filter(({ head, number }) => branches.has(head) && !conflicting.has(number));
  if (fixers.length === 0) {
    return forked;
  }
  const riding = new Set(open && (await hasRef(cwd, TRAIN)) ? await riders(cwd) : []);
  const free = new Set(
    await regularTrainPulls(
      cwd,
      fixers.map(({ number, headSha }) => ({ number, head: headSha })),
    ),
  );
  for (const fixer of fixers) {
    const { number, headSha } = fixer;
    if (!free.has(number) || riding.has(headSha) || (await isAncestor(cwd, headSha, MAIN))) {
      continue;
    }
    if (await startFixTrain(cwd, github, repo, forkBranch(number), [number], branchesOf([fixer]), onFixTrainError, { kind: 'fork', trigger: 'fork' })) {
      forked.add(number);
      return forked;
    }
  }
  return forked;
};

// Several riders split into two fix trains, once the runners can take their runs; a lone one, the culprit, is held at
// the failed head, which starts no run.
const unloadFailedTrain = async (
  { cwd, github, repo, onFixTrainError }: Context,
  failed: gh.OpenPull,
  onTrain: string[],
  listed: gh.OpenPull[],
  runnersFull: boolean,
  run: number | undefined,
) => {
  const riding = new Set(onTrain);
  const boarded = listed.filter(({ headSha }) => riding.has(headSha));
  const onBoard = boarded.map(({ number }) => number);
  const [only] = boarded;
  const parent = { branch: failed.head, number: failed.number, headSha: failed.headSha };
  // A rider that pushed or closed since the run is no longer on board, but the run tested it, so the one left isn't the
  // culprit: it splits off alone (#3135).
  if (boarded.length === 1 && only !== undefined && onTrain.length === 1) {
    await holdCulprit(cwd, { number: only.number, head: only.headSha }, parent, run);
  } else if (onBoard.length > 0 && onTrain.length > 1 && !runnersFull) {
    await splitFailedTrain(cwd, github, repo, parent, onBoard, branchesOf(listed), onFixTrainError, run);
  }
};

// The body is read only when the machine reaches it: a failed train that merges cleanly, with auto-merge on.
const trainOf = async ({ cwd, github, repo }: Context, open: gh.OpenPull, headRun: gh.Run | null, conflicting: boolean): Promise<Train> => {
  const ci = ciOf(headRun);
  const needsBody = ci === 'failure' && !conflicting && open.autoMerge;
  return {
    ci,
    conflicting,
    autoMerge: open.autoMerge,
    riders: await riders(cwd),
    leftOut: needsBody ? leftOutHeads((await gh.pullRequestBody(github, repo, open.number)).body) : [],
  };
};

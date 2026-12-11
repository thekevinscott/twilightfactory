import * as gh from 'twilight-gh';
import { NEXT_AFTER_MS } from 'twilight-train-machine';
import { agentIssues, branchIssue } from './agent-worktree.js';
import { type Input, readState } from './current-state.js';
import { fixTrainState } from './fix-train.js';
import { fixTrainInput } from './fix-train-input.js';
import { type TrainBreaks, trainBreaks } from './train-breaks.js';
import { comments } from './pull-request-comments.js';
import { mainLabel, type Tone } from './main-label.js';
import { leftOutHeads } from './train.js';
import { laneLineage, leftOutReasons, type SystemLineage } from './system-lineage.js';
import { trainRows, trainRunRows } from './train-lineage.js';
import { git, hasRef, isFeeder, isTrain, membersOf, TRAIN_BRANCH } from './train-refs.js';
import { regularTrainPulls } from './train-suspects.js';
import { type Counts, type LaneRead, type SystemMachine, systemCounts, systemMachines, trainRead } from './system-machines.js';
import { trainAsked } from './train-ask.js';

// The review site's system tab (#1926): each open train pull request as a lane of its riders, and every other open
// pull request apart with why. Read with the loop's held client and git's refs as the train tick last fetched them.

type GitHub = ReturnType<typeof gh.client>;

const STATES = { none: 'not started', running: 'testing', passed: 'passed', failed: 'failed', cancelled: 'cancelled' } as const;

export interface SystemCell {
  number: number;
  title: string;
  url: string;
  issue?: { number: number; url: string };
  culprit?: true;
  reason?: string;
  // When the next train leaves, for one waiting for it (#2944).
  departs?: SystemDeparture;
}

export interface SystemDeparture {
  ends: string;
  totalMs: number;
}

// An issue tf's agent works on with no pull request yet (#2568).
export interface SystemIssue {
  number: number;
  title: string;
  url: string;
}

export interface SystemLane {
  branch: string;
  number: number;
  url: string;
  state: (typeof STATES)[keyof typeof STATES];
  // What a running run is doing now, with how long since it started (#2574).
  doing?: string;
  // Its running job on GitHub Actions, else its run (#2724).
  runUrl?: string;
  riders: SystemCell[];
  lineage?: SystemLineage;
}

// For the "Start a train now" button: whether Kevin's ask waits for a train, and whether the runners hold it (#2732).
export interface SystemNextTrain {
  asked: boolean;
  runnersFull: boolean;
}

export interface SystemMain {
  label: string;
  tone?: Tone;
}

// Main's state as the pane shows it (#2408), and the system machine's; a failed read leaves the card without one.
const mainState = (github: GitHub, repo: string, main: Input | undefined): Promise<{ shown?: SystemMain; state?: string }> =>
  readState(github, repo, main).then(
    ({ run: _run, ...state }) => ({ shown: mainLabel(state), state: state.state }),
    () => ({}),
  );

const elapsed = (since: string | undefined, now: number) => {
  const minutes = since ? Math.max(0, Math.floor((now - Date.parse(since)) / 60_000)) : Number.NaN;
  if (Number.isNaN(minutes)) {
    return '';
  }
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
};

// The step names are train-tests.yml's; any other step before them is setup.
const stepDoing = (step: string, progress: gh.TestsProgress | undefined) => {
  if (step === 'Specs') {
    return progress ? `running specs, ${progress.done} of ${progress.total}` : 'running specs';
  }
  if (step === 'Timing budgets' || step === 'Spec prose') {
    return `running ${step.toLowerCase()}`;
  }
  return step.startsWith('Post ') || step === 'Complete job' ? 'finishing' : 'setting up';
};

// From gh's train watch, so the tab sends no read of its own (#2595).
const doing = (run: gh.Run, activity: gh.TrainRun | undefined): { doing: string; runUrl: string } => {
  const { jobs = [], progress } = activity ?? {};
  const job = jobs.find(({ status }) => status === 'in_progress');
  const step = job?.steps.find(({ status }) => status === 'in_progress')?.name;
  let now = 'running';
  if (gh.waitingForRunner(run) || (!job && jobs.some(({ status }) => gh.waitingForRunner({ status })))) {
    now = 'waiting for a runner';
  } else if (step) {
    now = stepDoing(step, progress);
  } else if (progress) {
    now = `running specs, ${progress.done} of ${progress.total}`;
  }
  const since = elapsed(run.startedAt ?? run.createdAt, Date.now());
  return { doing: since ? `${now}, ${since}` : now, runUrl: job?.url || run.url };
};

// A running run's step and its job, else the run that ended, when there is one.
const runActivity = (found: gh.Run | null, run: keyof typeof STATES, trainRun: (runId: number) => gh.TrainRun | undefined) => {
  if (!found) {
    return {};
  }
  return run === 'running' ? doing(found, trainRun(found.id)) : { runUrl: found.url };
};

// An issue's agent works while tf's worktree issue-<N> exists; once a pull request names the issue, its circle shows it.
const workingIssues = (paired: Set<number>, { agents, open }: { agents: { issue: number }[]; open: SystemIssue[] }): SystemIssue[] => {
  const worked = new Set(agents.map(({ issue }) => issue));
  return open
    .filter(({ number }) => worked.has(number) && !paired.has(number))
    .map(({ number, title, url }) => ({ number, title, url }))
    .toSorted((a, b) => a.number - b.number);
};

const WAITING = 'waiting for the next train';

// Why an open pull request rides no train.
const queueReason = (pull: gh.OpenPull, conflicted: boolean, leftOut: Map<string, string>, regular: Set<number>) => {
  if (pull.draft) {
    return 'a draft';
  }
  if (pull.base !== 'main') {
    return `into ${pull.base}`;
  }
  if (conflicted) {
    return 'conflicts with main';
  }
  const left = leftOut.get(pull.headSha);
  if (left) {
    return left;
  }
  if (!regular.has(pull.number)) {
    return 'held off the train';
  }
  return WAITING;
};

// While the train tests, the next one leaves once a pull request waiting for it has waited NEXT_AFTER_MS since its
// head was committed, as the train machine counts it (#2217, #2618).
const departure = async (cwd: string, testing: boolean, heads: string[]): Promise<SystemDeparture | undefined> => {
  if (!testing) {
    return undefined;
  }
  const committed = await Promise.all(heads.map(sha => git(cwd, 'log', '-1', '--format=%ct', sha).then(Number, () => Number.NaN)));
  const first = Math.min(...committed.filter(Number.isFinite));
  return Number.isFinite(first) ? { ends: new Date(first * 1000 + NEXT_AFTER_MS).toISOString(), totalMs: NEXT_AFTER_MS } : undefined;
};

// Before gh's watch has read the runs, the first ask starts it, and main's card goes without the counts.
const breaksOf = (cwd: string, finished: gh.FinishedTrainRun[] | undefined) => (finished ? trainBreaks(cwd, finished).catch(() => undefined) : undefined);

// The regular train first, then the others by pull request.
const laneOrder = ({ head, number }: gh.OpenPull) => (head === TRAIN_BRANCH ? -1 : number);

export const systemView = async (
  cwd: string,
  github: GitHub,
  repo: string,
  main?: Input,
  held: GitHub = github,
  trainRun: (runId: number) => gh.TrainRun | undefined = () => undefined,
  finishedTrainRuns: () => gh.FinishedTrainRun[] | undefined = () => undefined,
  issueStates: () => Promise<string[]> = async () => [],
): Promise<{
  lanes: SystemLane[];
  apart: SystemCell[];
  working: SystemIssue[];
  nextTrain: SystemNextTrain;
  main?: SystemMain;
  machines: SystemMachine[];
  counts: Counts;
  breaks?: TrainBreaks;
}> => {
  const health = mainState(github, repo, main);
  // Held only: tf's state read lists open issues, so the tab sends no issue read of its own.
  const issues = (async () => {
    const agents = await agentIssues(cwd);
    return { agents, open: agents.length > 0 ? await gh.openIssues(held, repo) : [] };
  })().catch(() => ({ agents: [], open: [] }));
  const breaks = breaksOf(cwd, finishedTrainRuns());
  const listed = await gh.openPulls(github, repo);
  // In GitHub's order, as tf's state read asks, so the held client answers it.
  const details = new Map(
    (
      await gh
        .pullRequestDetails(
          github,
          repo,
          listed.map(({ number }) => number),
        )
        .catch(() => [])
    ).map(detail => [detail.number, detail]),
  );
  const pulls = listed.toSorted((a, b) => a.number - b.number);
  // Its issue by tf's issue-<N> branch (#701), else the first one it closes (#2213).
  const issueOf = (pull: gh.OpenPull) => {
    const number = branchIssue(pull.head) ?? details.get(pull.number)?.closes[0];
    return number ? { issue: { number, url: pull.url.replace(/\/pull\/\d+$/, `/issues/${number}`) } } : {};
  };
  const cell = (pull: gh.OpenPull, more: Pick<SystemCell, 'culprit' | 'reason' | 'departs'> = {}): SystemCell => ({
    number: pull.number,
    title: details.get(pull.number)?.title ?? '',
    url: pull.url,
    ...issueOf(pull),
    ...more,
  });
  const feeders = pulls.filter(isFeeder);
  const trains = pulls.filter(isTrain).toSorted((a, b) => laneOrder(a) - laneOrder(b));
  const riding = new Set<number>();
  const lanes: SystemLane[] = [];
  const ran: LaneRead[] = [];
  const rows = await trainRows(cwd).catch(() => []);
  const syncedRuns = await trainRunRows(cwd).catch(() => []);
  let runnersFull = false;
  const laneOf = async (pull: gh.OpenPull) => {
    const ref = `refs/remotes/origin/${pull.head}`;
    const members = (await hasRef(cwd, ref)) ? await membersOf(cwd, ref, feeders) : [];
    // A split whose pull requests have all moved on is about to close (#2867).
    if (members.length === 0 && pull.head !== TRAIN_BRANCH) {
      return;
    }
    // Comments only as the train tick last read them, so a poll sends none (#2634).
    const answers = (_: GitHub, at: string, number: number) => comments(held, at, number).catch(() => []);
    const { input, run: found } = await fixTrainInput(cwd, github, repo, ref, members, pull.headSha, undefined, false, answers).catch(() => ({
      input: { pulls: members, current: true, run: 'none' as const, answered: false },
      run: null,
    }));
    const { run } = input;
    const culprit = members.length === 1 && fixTrainState(input) === 'CULPRIT';
    runnersFull ||= found !== null && gh.waitingForRunner(found);
    for (const number of members) {
      riding.add(number);
    }
    ran.push({ open: pull, run, found, members });
    lanes.push({
      branch: pull.head,
      number: pull.number,
      url: pull.url,
      state: STATES[run],
      ...runActivity(found, run, trainRun),
      riders: feeders.filter(({ number }) => members.includes(number)).map(rider => cell(rider, culprit ? { culprit: true } : {})),
      ...laneLineage(rows, pull, STATES[run], syncedRuns),
    });
  };
  for (const open of trains) {
    await laneOf(open);
  }
  const trainPull = trains.find(({ head }) => head === TRAIN_BRANCH);
  const leftOut = leftOutReasons(trains, rows, leftOutHeads((trainPull && details.get(trainPull.number)?.body) ?? ''));
  const regular = new Set(
    await regularTrainPulls(
      cwd,
      feeders.map(({ number, headSha }) => ({ number, head: headSha })),
    ).catch(() => feeders.map(({ number }) => number)),
  );
  const reason = (pull: gh.OpenPull) => queueReason(pull, details.get(pull.number)?.conflicted === true, leftOut, regular);
  const queued = pulls.filter(pull => !(isTrain(pull) || riding.has(pull.number))).map(pull => ({ pull, reason: reason(pull) }));
  const testing = lanes.some(({ branch, state: at }) => branch === TRAIN_BRANCH && (at === STATES.running || at === STATES.none));
  const departs = await departure(
    cwd,
    testing,
    queued.filter(({ reason: why }) => why === WAITING).map(({ pull }) => pull.headSha),
  );
  const apart = queued.map(({ pull, reason: why }) => cell(pull, { reason: why, ...(departs && why === WAITING ? { departs } : {}) }));
  const working = workingIssues(new Set(pulls.flatMap(pull => issueOf(pull).issue?.number ?? [])), await issues);
  const [{ shown, state }, broke] = await Promise.all([health, breaks]);
  const train = trainRead(
    ran,
    feeders.filter(({ number }) => regular.has(number)),
    details,
  );
  const placed = [...lanes.flatMap(({ state: at, riders }) => riders.map(() => at)), ...apart.map(({ reason: why = '' }) => why)];
  const [machines, counts] = await Promise.all([systemMachines(cwd, state, train), systemCounts(cwd, placed, issueStates)]);
  return {
    lanes,
    apart,
    working,
    nextTrain: { asked: await trainAsked(cwd), runnersFull },
    ...(shown ? { main: shown } : {}),
    machines,
    counts,
    ...(broke ? { breaks: broke } : {}),
  };
};

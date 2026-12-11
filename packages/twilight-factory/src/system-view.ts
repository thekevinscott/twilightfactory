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
import { git, hasRef, isFeeder, isTrain, membersOf, TRAIN_BRANCH } from './train-refs.js';
import { regularTrainPulls } from './train-suspects.js';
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
  // Each spec a running run has failed so far, with its first message line (#2725).
  failures?: { name: string; message: string }[];
  // Its running job on GitHub Actions, else its run (#2724).
  runUrl?: string;
  riders: SystemCell[];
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

// Main's state as the pane shows it (#2408); a failed read leaves the card without one.
const mainState = (github: GitHub, repo: string, main: Input | undefined): Promise<SystemMain | undefined> =>
  readState(github, repo, main).then(
    ({ run: _run, ...state }) => mainLabel(state),
    () => undefined,
  );

const minutes = (ms: number) => {
  const whole = Math.max(0, Math.floor(ms / 60_000));
  return whole < 60 ? `${whole}m` : `${Math.floor(whole / 60)}h${String(whole % 60).padStart(2, '0')}m`;
};

const specs = (progress: gh.TestsProgress) => {
  const count = `running specs, ${progress.done} of ${progress.total}`;
  return progress.failed.length > 0 ? `${count}, ${progress.failed.length} failed` : count;
};

// The step names are train-tests.yml's; any other step before them is setup.
const stepDoing = (step: string, progress: gh.TestsProgress | undefined) => {
  if (step === 'Specs') {
    return progress ? specs(progress) : 'running specs';
  }
  if (step === 'Timing budgets' || step === 'Spec prose') {
    return `running ${step.toLowerCase()}`;
  }
  return step.startsWith('Post ') || step === 'Complete job' ? 'finishing' : 'setting up';
};

// How long it has run, and about how long is left against recent green train runs (#2725); past that, elapsed alone.
const timing = (run: gh.Run, typicalMs: number | undefined, now: number) => {
  const started = Date.parse(run.startedAt ?? run.createdAt);
  if (Number.isNaN(started)) {
    return [];
  }
  const ran = now - started;
  const left = typicalMs === undefined ? 0 : typicalMs - ran;
  return left >= 60_000 ? [minutes(ran), `about ${minutes(left)} left`] : [minutes(ran)];
};

// From gh's train watch, so the tab sends no read of its own (#2595).
const doing = (run: gh.Run, activity: gh.TrainRun | undefined): { doing: string; runUrl: string } => {
  const { jobs = [], progress, typicalMs } = activity ?? {};
  const job = jobs.find(({ status }) => status === 'in_progress');
  const step = job?.steps.find(({ status }) => status === 'in_progress')?.name;
  let now = 'running';
  if (gh.waitingForRunner(run) || (!job && jobs.some(({ status }) => gh.waitingForRunner({ status })))) {
    now = 'waiting for a runner';
  } else if (step) {
    now = stepDoing(step, progress);
  } else if (progress) {
    now = specs(progress);
  }
  return { doing: [now, ...timing(run, typicalMs, Date.now())].join(', '), runUrl: job?.url || run.url };
};

const failures = (activity: gh.TrainRun | undefined) => {
  const { failed = [], messages = {} } = activity?.progress ?? {};
  return failed.length > 0 ? { failures: failed.map(name => ({ name, message: messages[name] ?? '' })) } : {};
};

// A running run's step, job and failures, else the run that ended, when there is one.
const runActivity = (found: gh.Run | null, run: keyof typeof STATES, trainRun: (runId: number) => gh.TrainRun | undefined) => {
  if (!found) {
    return {};
  }
  return run === 'running' ? { ...doing(found, trainRun(found.id)), ...failures(trainRun(found.id)) } : { runUrl: found.url };
};

const WAITING = 'waiting for the next train';

// While the train tests, the next one leaves once a pull request waiting for it has waited NEXT_AFTER_MS since its
// head was committed, as the train machine counts it (#2217, #2618).
const departure = async (cwd: string, heads: string[]): Promise<SystemDeparture | undefined> => {
  const committed = await Promise.all(heads.map(sha => git(cwd, 'log', '-1', '--format=%ct', sha).then(Number, () => Number.NaN)));
  const first = Math.min(...committed.filter(Number.isFinite));
  return Number.isFinite(first) ? { ends: new Date(first * 1000 + NEXT_AFTER_MS).toISOString(), totalMs: NEXT_AFTER_MS } : undefined;
};

// A split whose pull requests have all moved on is about to close (#2867).
const closingSplit = (open: gh.OpenPull, members: number[]) => members.length === 0 && open.head !== TRAIN_BRANCH;

const breaksOf = (cwd: string, finished: gh.FinishedTrainRun[] | undefined) => (finished ? trainBreaks(cwd, finished).catch(() => undefined) : undefined);

const workingIssues = (
  paired: Set<number>,
  { agents, open }: { agents: { issue: number }[]; open: { number: number; title: string; url: string }[] },
): SystemIssue[] => {
  const worked = new Set(agents.map(({ issue }) => issue));
  return open
    .filter(({ number }) => worked.has(number) && !paired.has(number))
    .map(({ number, title, url }) => ({ number, title, url }))
    .toSorted((a, b) => a.number - b.number);
};

const queueReason = (pull: gh.OpenPull, conflicted: boolean, leftOut: Set<string>, regular: Set<number>) => {
  if (pull.draft) {
    return 'a draft';
  }
  if (pull.base !== 'main') {
    return `into ${pull.base}`;
  }
  if (conflicted) {
    return 'conflicts with main';
  }
  if (leftOut.has(pull.headSha)) {
    return 'left out of the last build';
  }
  if (!regular.has(pull.number)) {
    return 'held off the train';
  }
  return WAITING;
};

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
): Promise<{
  lanes: SystemLane[];
  apart: SystemCell[];
  working: SystemIssue[];
  nextTrain: SystemNextTrain;
  main?: SystemMain;
  breaks?: TrainBreaks;
}> => {
  const health = mainState(github, repo, main);
  // Held only: tf's state read lists open issues, so the tab sends no issue read of its own.
  const issues = (async () => {
    const agents = await agentIssues(cwd);
    return { agents, open: agents.length > 0 ? await gh.openIssues(held, repo) : [] };
  })().catch(() => ({ agents: [], open: [] }));
  // Before gh's watch has read the runs, the first ask starts it, and main's card goes without the counts.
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
  const rode: number[] = [];
  const lanes: SystemLane[] = [];
  let runnersFull = false;
  for (const open of trains) {
    const ref = `refs/remotes/origin/${open.head}`;
    const members = (await hasRef(cwd, ref)) ? await membersOf(cwd, ref, feeders) : [];
    if (closingSplit(open, members)) {
      continue;
    }
    // Comments only as the train tick last read them, so a poll sends none (#2634).
    const answers = (_: GitHub, at: string, number: number) => comments(held, at, number).catch(() => []);
    const { input, run: found } = await fixTrainInput(cwd, github, repo, ref, members, open.headSha, undefined, false, answers).catch(() => ({
      input: { pulls: members, current: true, run: 'none' as const, answered: false },
      run: null,
    }));
    const { run } = input;
    const culprit = members.length === 1 && fixTrainState(input) === 'CULPRIT';
    runnersFull ||= found !== null && gh.waitingForRunner(found);
    rode.push(...members);
    lanes.push({
      branch: open.head,
      number: open.number,
      url: open.url,
      state: STATES[run],
      ...runActivity(found, run, trainRun),
      riders: feeders.filter(({ number }) => members.includes(number)).map(pull => cell(pull, culprit ? { culprit: true } : {})),
    });
  }
  const riding = new Set(rode);
  const trainPull = trains.find(({ head }) => head === TRAIN_BRANCH);
  const leftOut = new Set(leftOutHeads((trainPull && details.get(trainPull.number)?.body) ?? ''));
  const regular = new Set(
    await regularTrainPulls(
      cwd,
      feeders.map(({ number, headSha }) => ({ number, head: headSha })),
    ).catch(() => feeders.map(({ number }) => number)),
  );
  const reason = (pull: gh.OpenPull) => queueReason(pull, details.get(pull.number)?.conflicted === true, leftOut, regular);
  const queued = pulls.filter(pull => !(isTrain(pull) || riding.has(pull.number))).map(pull => ({ pull, reason: reason(pull) }));
  const testing = lanes.some(({ branch, state }) => branch === TRAIN_BRANCH && (state === STATES.running || state === STATES.none));
  const departs = testing
    ? await departure(
        cwd,
        queued.filter(({ reason: why }) => why === WAITING).map(({ pull }) => pull.headSha),
      )
    : undefined;
  const apart = queued.map(({ pull, reason: why }) => cell(pull, { reason: why, ...(departs && why === WAITING ? { departs } : {}) }));
  // An issue's agent works while tf's worktree issue-<N> exists; once a pull request names the issue, its circle shows it.
  const working = workingIssues(new Set(pulls.flatMap(pull => issueOf(pull).issue?.number ?? [])), await issues);
  const [shown, broke] = await Promise.all([health, breaks]);
  return {
    lanes,
    apart,
    working,
    nextTrain: { asked: await trainAsked(cwd), runnersFull },
    ...(shown ? { main: shown } : {}),
    ...(broke ? { breaks: broke } : {}),
  };
};

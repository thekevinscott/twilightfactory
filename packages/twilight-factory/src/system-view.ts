import { readFile } from 'node:fs/promises';
import path from 'node:path';
import * as gh from 'twilight-gh';
import { processAlive } from './agent-requests.js';
import { agentWorktree, branchIssue } from './agent-worktree.js';
import { type Input, readState } from './current-state.js';
import { fixTrainState } from './fix-train.js';
import { fixTrainInput } from './fix-train-input.js';
import { PULL_REQUEST_STATE_FILE } from './implementors/pull-request.js';
import { type TrainBreaks, trainBreaks } from './train-breaks.js';
import { comments } from './pull-request-comments.js';
import { mainLabel, type Tone } from './main-label.js';
import { leftOutHeads } from './train.js';
import { hasRef, isFeeder, isTrain, membersOf, TRAIN_BRANCH } from './train-refs.js';
import { type Day, throughput } from './throughput.js';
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
}

// A failed train's culprit's agent, named as the mod names it, and how it is doing (#2870).
export interface SystemAgent {
  name: string;
  status: 'not started' | 'working' | 'pushing a fix' | 'answered' | 'pushed a fix';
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
  agent?: SystemAgent;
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
  if (step === 'Timing budgets') {
    return 'running timing budgets';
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

// From the agent machine's state file in the pull request's worktree. Its push deletes the file and moves the head
// off the train, which the caller sees.
const agentStatus = async (cwd: string, branch: string): Promise<SystemAgent['status']> => {
  const file = path.join(await agentWorktree(cwd, branch), PULL_REQUEST_STATE_FILE);
  const state = await readFile(file, 'utf8').then(
    text => JSON.parse(text) as { state?: string; pid?: number; finished?: boolean },
    () => undefined,
  );
  if (state?.state === 'working' && processAlive(state.pid)) {
    return 'working';
  }
  if (state?.state === 'complete') {
    return state.finished ? 'answered' : 'pushing a fix';
  }
  return 'not started';
};

// A fix train's body lists the pull requests its build merged (#2721), so a culprit that pushed is still known.
const builtMembers = (body: string | undefined) => [...(body ?? '').matchAll(/^- #(?<number>\d+)\s*$/gm)].map(({ groups }) => Number(groups?.number));

const culpritAgent = async (cwd: string, members: number[], body: string | undefined, pulls: gh.OpenPull[]): Promise<SystemAgent | undefined> => {
  const [only, ...others] = members;
  if (only !== undefined && others.length === 0) {
    const pull = pulls.find(({ number }) => number === only);
    return pull && { name: `pr #${only}`, status: await agentStatus(cwd, pull.head) };
  }
  const named = builtMembers(body);
  const [held] = named;
  if (members.length === 0 && named.length === 1 && pulls.some(({ number }) => number === held)) {
    return { name: `pr #${held}`, status: 'pushed a fix' };
  }
};

// Only a failed train's card names an agent.
const laneAgent = async (failed: boolean, ...args: Parameters<typeof culpritAgent>): Promise<{ agent?: SystemAgent }> => {
  const agent = failed ? await culpritAgent(...args) : undefined;
  return agent ? { agent } : {};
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
  nextTrain: SystemNextTrain;
  main?: SystemMain;
  throughput?: Day[];
  breaks?: TrainBreaks;
}> => {
  const health = mainState(github, repo, main);
  // What `tf throughput` prints for its default week, read the same way (#2826).
  const perDay = throughput(cwd, new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10)).then(
    ({ days }) => days,
    () => undefined,
  );
  // Before gh's watch has read the runs, the first ask starts it, and main's card goes without the counts.
  const finished = finishedTrainRuns();
  const breaks = finished ? trainBreaks(cwd, finished).catch(() => undefined) : undefined;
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
  const cell = (pull: gh.OpenPull, more: Pick<SystemCell, 'culprit' | 'reason'> = {}): SystemCell => ({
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
  let runnersFull = false;
  for (const open of trains) {
    const ref = `refs/remotes/origin/${open.head}`;
    const members = (await hasRef(cwd, ref)) ? await membersOf(cwd, ref, feeders) : [];
    // Comments only as the train tick last read them, so a poll sends none (#2634).
    const answers = (_: GitHub, at: string, number: number) => comments(held, at, number).catch(() => []);
    const { input, run: found } = await fixTrainInput(cwd, github, repo, ref, members, open.headSha, undefined, false, answers).catch(() => ({
      input: { pulls: members, current: true, run: 'none' as const, answered: false },
      run: null,
    }));
    const { run } = input;
    const culprit = members.length === 1 && fixTrainState(input) === 'CULPRIT';
    const agent = await laneAgent(run === 'failed', cwd, members, details.get(open.number)?.body, feeders);
    runnersFull ||= found !== null && gh.waitingForRunner(found);
    for (const number of members) {
      riding.add(number);
    }
    lanes.push({
      branch: open.head,
      number: open.number,
      url: open.url,
      state: STATES[run],
      ...runActivity(found, run, trainRun),
      riders: feeders.filter(({ number }) => members.includes(number)).map(pull => cell(pull, culprit ? { culprit: true } : {})),
      ...agent,
    });
  }
  const trainPull = trains.find(({ head }) => head === TRAIN_BRANCH);
  const leftOut = new Set(leftOutHeads((trainPull && details.get(trainPull.number)?.body) ?? ''));
  const regular = new Set(
    await regularTrainPulls(
      cwd,
      feeders.map(({ number, headSha }) => ({ number, head: headSha })),
    ).catch(() => feeders.map(({ number }) => number)),
  );
  const reason = (pull: gh.OpenPull) => {
    if (pull.draft) {
      return 'a draft';
    }
    if (pull.base !== 'main') {
      return `into ${pull.base}`;
    }
    if (details.get(pull.number)?.conflicted) {
      return 'conflicts with main';
    }
    if (leftOut.has(pull.headSha)) {
      return 'left out of the last build';
    }
    if (!regular.has(pull.number)) {
      return 'held off the train';
    }
    return 'waiting for the next train';
  };
  const apart = pulls.filter(pull => !(isTrain(pull) || riding.has(pull.number))).map(pull => cell(pull, { reason: reason(pull) }));
  const [shown, week, broke] = await Promise.all([health, perDay, breaks]);
  return {
    lanes,
    apart,
    nextTrain: { asked: await trainAsked(cwd), runnersFull },
    ...(shown ? { main: shown } : {}),
    ...(week ? { throughput: week } : {}),
    ...(broke ? { breaks: broke } : {}),
  };
};

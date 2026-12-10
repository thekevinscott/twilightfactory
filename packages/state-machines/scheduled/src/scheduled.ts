import { CronExpressionParser } from 'cron-parser';
import { machine } from 'twilight-state-machine';

export type ScheduledState = 'NEW_RUN' | 'AGENT' | 'DISPATCH' | 'CANCEL' | 'WAIT';

// The agent machine's state file, plus `due`: the cron fire this run answers.
export interface ScheduledStateFile {
  state: 'not-started' | 'working' | 'complete';
  tries: number;
  pid?: number;
  seen?: string;
  due?: string;
  // An agent that dispatches its workflow: the workflow's newest run when tf dispatched it, or the run the agent read (#2643).
  run?: number;
  // The workflow run tf cancelled so it gave way to CI, which it dispatches again once CI is quiet (#2644).
  yielded?: number;
}

// For an agent whose agent.json sets `dispatch` (#2643), read from GitHub.
export interface DispatchInput {
  // The workflow's newest run on main; undefined when it has none.
  latest: { id: number; completed: boolean; cancelled: boolean; createdAt: number } | undefined;
  // The state file's `run`; undefined before tf first dispatched.
  read: number | undefined;
  // The state file's `yielded`: the run tf cancelled for CI (#2644).
  yielded: number | undefined;
  // Epoch milliseconds of the newest start or end of any CI run; `now` while one is going.
  lastCi: number | undefined;
  // A tests.yml, train-tests.yml or pr-tests.yml run is going, which the workflow's run gives way to (#2644).
  ciGoing: boolean;
}

export interface ScheduledInput {
  // From agents/<name>/agent.json, read in UTC.
  cron: string;
  // A run started and is not finished: not complete, or its pull request is still open, or its reported issues are not filed yet.
  running: boolean;
  // The state file's `due`: the cron fire the last run answered. Undefined when the agent never ran.
  due: string | undefined;
  // Epoch milliseconds, so the machine stays pure.
  now: number;
  // Main's tests are failing: its last completed tests.yml run did not pass.
  failing: boolean;
  // agent.json's `runWhileFailing`; off by default (#1625).
  runWhileFailing: boolean;
  // agent.json's `active`; on unless set to false (#2347).
  active: boolean;
  // A run was asked for now: the state file is there with no `due` (#1253).
  requested: boolean;
  // Set for an agent that has tf dispatch its workflow instead of firing on a cron (#2643).
  dispatch?: DispatchInput | undefined;
}

export type ScheduledInputs = { [K in keyof ScheduledInput]: AsyncIterable<ScheduledInput[K]> };

// prev() is strictly before currentDate, so a fire at exactly `now` counts.
export const latestFire = (cron: string, now: number): string =>
  CronExpressionParser.parse(cron, { currentDate: new Date(now + 1), tz: 'UTC' })
    .prev()
    .toISOString() ?? '';

// The cron's first fire after `now`, as an ISO string.
export const nextFire = (cron: string, now: number): string =>
  CronExpressionParser.parse(cron, { currentDate: new Date(now), tz: 'UTC' })
    .next()
    .toISOString() ?? '';

export const DISPATCH_EVERY_MS = 24 * 60 * 60_000;
export const QUIET_MS = 30 * 60_000;

// No CI run started or ended for 30 minutes.
const quiet = (now: number, lastCi: number | undefined) => lastCi === undefined || now - lastCi > QUIET_MS;

// A day since the last run, the later of the dispatch and the workflow's newest, and CI is quiet.
const quietDay = (due: string | undefined, now: number, newest: number | undefined, lastCi: number | undefined) => {
  const last = Math.max(due === undefined ? Number.NEGATIVE_INFINITY : Date.parse(due), newest ?? Number.NEGATIVE_INFINITY);
  return now - last >= DISPATCH_EVERY_MS && quiet(now, lastCi);
};

// The workflow's newest run once it ended: the one tf cancelled goes again once CI is quiet, without waiting a day, and a
// newer one than the agent last read starts it (#2644). Undefined when neither holds.
const endedRun = ({ now, failing, runWhileFailing }: ScheduledInput, { latest, read, yielded, lastCi }: DispatchInput): ScheduledState | undefined => {
  if (latest?.cancelled && latest.id === yielded) {
    return quiet(now, lastCi) && !(failing && !runWhileFailing) ? 'DISPATCH' : 'WAIT';
  }
  if (latest !== undefined && read !== undefined && latest.id !== read) {
    return 'NEW_RUN';
  }
  return undefined;
};

// A run is due a day after the last, once CI is quiet (#2643). It isn't urgent: a going run gives way to CI (#2644).
const dispatchState = (input: ScheduledInput, dispatch: DispatchInput): ScheduledState => {
  const { due, now, failing, runWhileFailing, active, requested } = input;
  const { latest, lastCi, ciGoing } = dispatch;
  if (latest !== undefined && !latest.completed) {
    return ciGoing ? 'CANCEL' : 'WAIT';
  }
  const ended = endedRun(input, dispatch);
  if (ended !== undefined) {
    return ended;
  }
  if (!(active || requested)) {
    return 'WAIT';
  }
  if (failing && !runWhileFailing) {
    return 'WAIT';
  }
  return requested || quietDay(due, now, latest?.createdAt, lastCi) ? 'DISPATCH' : 'WAIT';
};

export const scheduledState = (input: ScheduledInput): ScheduledState => {
  const { cron, running, due, now, failing, runWhileFailing, active, requested, dispatch } = input;
  if (running) {
    return 'AGENT';
  }
  if (dispatch !== undefined) {
    return dispatchState(input, dispatch);
  }
  if (!(active || requested)) {
    return 'WAIT';
  }
  if (failing && !runWhileFailing) {
    return 'WAIT';
  }
  if (due === undefined) {
    return 'NEW_RUN';
  }
  return Date.parse(latestFire(cron, now)) > Date.parse(due) ? 'NEW_RUN' : 'WAIT';
};

export const scheduledMachine = (inputs: ScheduledInputs): AsyncGenerator<ScheduledState, void, undefined> => machine(inputs, scheduledState);

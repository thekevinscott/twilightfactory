import { setTimeout as sleep } from 'node:timers/promises';
import * as gh from 'twilight-gh';
import { systemState } from 'twilight-system-machine';
import { commitStatuses } from './commit-statuses.js';
import { systemImplementor } from './implementors/system.js';
import { decided } from './machine-states.js';
import { appConfigFile } from './token.js';

// One tick of the system machine: reads its inputs from GH's main events, decides, and runs the implementor's action (packages/state-machines/system/README.md).
type GitHub = ReturnType<typeof gh.client>;

export interface MainState {
  state: string;
  running?: gh.Kind;
  // A run in progress: when it started, and the last green run's duration in seconds, for the status row's progress.
  started?: string;
  typical?: number;
  fixing?: number[];
  lastRun?: number;
  // The last run failed and no fix's own run vouches for main's head.
  failing?: true;
  progress?: gh.TestsProgress;
  // GitHub refused tf's last dispatch of tests on main's head (#1343).
  dispatchFailed?: true;
}

// What the row flags beside the state: a dispatch GitHub refused (#1343).
const warningsFor = async (first: Input, state: string, head: string) => {
  const refused = state === 'GO' && head !== '' && (await first('main.dispatch_failed'));
  return refused ? { dispatchFailed: true as const } : {};
};

type MainType =
  | 'main.run'
  | 'main.green_run'
  | 'main.completed_run'
  | 'main.head'
  | 'main.red_issues'
  | 'main.fixer_filed'
  | 'main.fix_passed'
  | 'main.dispatch_failed'
  | 'runs.newest'
  | 'runs.ci';
export type Input = <K extends MainType>(type: K) => Promise<gh.GHEvents[K]>;

// Each input is the first event of its type. A failed read rejects, so the status shows the error.
const oneShot = (github: GitHub, repo: string) => {
  let failed: (error: unknown) => void = () => undefined;
  const failure = new Promise<never>((_, reject) => {
    failed = reject;
  });
  failure.catch(() => undefined);
  const source = new gh.GH({ github, repo, onError: error => failed(error) });
  const first: Input = async type => {
    const values = gh.stream(source, type);
    try {
      const { done, value } = await Promise.race([values.next(), failure]);
      if (done) {
        throw new Error(`no ${type} event`);
      }
      return value;
    } finally {
      void values.return?.();
    }
  };
  return { first, stop: () => source.stop() };
};

// GitHub lists a dispatched run seconds later; past this the GO gives up waiting and the tf/tests mark guards the head.
// Specs whose GitHub never lists it set it short (#3680).
const listedWait = () => Number(process.env.TF_LISTED_WAIT_MS) || 30_000;

const inputWait = () => Number(process.env.TF_INPUT_WAIT_MS) || 60_000;

// The loop's main machine reads from one GH that outlives its ticks (#1390), so a tick costs no read of its own.
// A failed poll rejects only until the first value; after it a tick reads the last value heard.
// Its calls, the red issue it files included, go ahead of the agents' in the token's pool (#1848).
export const mainInputs = (shared: GitHub, repo: string, interval: number, changed: () => void, cwd: string) => {
  const github = gh.urgentClient(shared);
  const statuses = commitStatuses(cwd);
  let statusesHeard = false;
  const heard = new Map<MainType, unknown>();
  let failure: unknown;
  let waiting: (() => void)[] = [];
  const wake = () => {
    const woken = waiting;
    waiting = [];
    for (const resolve of woken) {
      resolve();
    }
  };
  const news = () =>
    new Promise<void>(resolve => {
      waiting.push(resolve);
    });
  const source = new gh.GH({
    github,
    repo,
    interval,
    onError: error => {
      failure = error;
      wake();
    },
  });
  // Watched from a tick's first ask, so a read no tick has needed can't fail or stall the ones it does (#1326, #1486).
  const offs = new Map<MainType, () => void>();
  const watch = (type: MainType) => {
    if (offs.has(type)) {
      return;
    }
    // A type's first value answers the read that asked for it, so only a later one is a change to rerun on.
    offs.set(
      type,
      source.on(type, ({ data }) => {
        const known = heard.has(type);
        heard.set(type, data);
        failure = undefined;
        wake();
        if (known) {
          changed();
        }
      }),
    );
  };
  // Main's commit statuses go into tf's store, which the GO and the fixer read instead of GitHub (#3396). Watched from
  // the first tick that acts, so an idle tf never reads them (#1377). Each commit maps to whether its last list was read.
  const statusesRead = new Map<string, boolean>();
  let offStatuses: (() => void) | undefined;
  const watchStatuses = () => {
    offStatuses ??= source.on('main.statuses', ({ data }) => {
      for (const { sha, statuses: listed } of data) {
        if (listed === null) {
          statusesRead.set(sha, statusesRead.get(sha) ?? false);
          continue;
        }
        statusesRead.set(sha, true);
        void statuses.put(sha, listed).catch(() => undefined);
      }
      statusesHeard = true;
      wake();
    });
  };
  // Once the first statuses read is in the store, or the input wait passes, so a restart's GO sees its earlier mark.
  // With `sha`, GitHub must have listed that commit's statuses: a GO that can't see its earlier mark must not dispatch.
  const statusesStored = async (sha?: string) => {
    watchStatuses();
    const deadline = Date.now() + inputWait();
    const unheard = () => (sha === undefined ? !statusesHeard : !statusesRead.has(sha)) && failure === undefined && Date.now() < deadline;
    while (unheard()) {
      await Promise.race([news(), sleep(deadline - Date.now(), undefined, { ref: false })]);
    }
    if (sha !== undefined && statusesRead.get(sha) !== true) {
      throw failure ?? new Error(`could not read the statuses of ${sha.slice(0, 7)}`);
    }
    await statuses.settled();
  };
  // A tick that never hears its input would hold the machine, and every tick after it, with nothing logged (#1486).
  const first: Input = async type => {
    watch(type);
    const wait = inputWait();
    const deadline = Date.now() + wait;
    while (!heard.has(type)) {
      if (failure !== undefined) {
        throw failure;
      }
      const left = deadline - Date.now();
      if (left <= 0) {
        throw new Error(`no answer from GitHub for ${type} in ${wait / 1000}s`);
      }
      await Promise.race([news(), sleep(left, undefined, { ref: false })]);
    }
    return heard.get(type) as gh.GHEvents[typeof type];
  };
  // Until main's run input names a run other than `before`, or `ms` pass.
  const runListed = async (before: number | undefined, ms: number) => {
    watch('main.run');
    const deadline = Date.now() + ms;
    while ((heard.get('main.run') as gh.Run | null | undefined)?.id === before && Date.now() < deadline) {
      await Promise.race([news(), sleep(deadline - Date.now(), undefined, { ref: false })]);
    }
  };
  return {
    github,
    runListed,
    repo,
    first,
    statuses,
    statusesStored,
    stop: async () => {
      offStatuses?.();
      for (const off of offs.values()) {
        off();
      }
      failure = new Error("main's inputs stopped");
      wake();
      await source.stop();
    },
  };
};

export type MainInputs = ReturnType<typeof mainInputs>;

// Main's last completed tests run failed (#1935). tf files no red issue since #1809.
// Under trains tf runs no tests on main (#1924), so its last run is stale and main counts as passing (#1956).
export const mainFailing = async (first: Input, train = false) => {
  if (train) {
    return false;
  }
  const run = await first('main.completed_run');
  return run !== null && run.conclusion !== 'success';
};

// The newest completed run when it failed, which a fixer works from: while a run is in progress, the one before it (#2464).
const failedRun = async (first: Input, run: gh.Run | null, inProgress: boolean) => {
  const completed = inProgress ? await first('main.completed_run') : run;
  return completed !== null && gh.isRed(completed) ? completed : null;
};

const readMain = async (first: Input) => {
  // Asked with main.run so both pick from one listing of the runs, which takes GitHub about 2s (#1223).
  const greenRun = first('main.green_run');
  greenRun.catch(() => undefined);
  const run = await first('main.run');
  // Only what the machine reaches: a run in progress decides alone, and only a failed run with new commits asks whether
  // the latest fix passed. A failed run reads the red issues, as a fixer waits for an open one (#2464). With no run, the
  // head marks the first dispatch (#1326).
  const inProgress = run !== null && run.status !== 'completed';
  const red = run !== null && !inProgress && run.conclusion !== 'success';
  const failed = await failedRun(first, run, inProgress);
  const [head, fixing, green, filed] = await Promise.all([
    inProgress ? '' : first('main.head'),
    red || failed ? first('main.red_issues') : [],
    inProgress ? greenRun : null,
    failed ? first('main.fixer_filed') : false,
  ]);
  const fixPassed = red && head !== run.headSha ? await first('main.fix_passed') : false;
  const input = { lastRun: run, head, fixPassed, failed, fixing: fixing.length > 0, filed };
  const state = systemState(input);
  return { run, inProgress, red, failed, head, fixing, green, fixPassed, state, input };
};

const decide = async (first: Input) => {
  const { run, inProgress, red, failed, head, fixing, green, fixPassed, state, input } = await readMain(first);
  const flags = await warningsFor(first, state, head);
  // Filing a fixer leaves main as it was, so the row draws it as STOP.
  const drawn = state === 'FIX' ? 'STOP' : state;
  const shown: MainState =
    run !== null && inProgress
      ? { state: drawn, running: gh.runKind(run), started: run.startedAt, typical: (green && gh.duration(green)) ?? undefined, ...flags }
      : { state: drawn, fixing, lastRun: run?.id, ...(red && !fixPassed ? { failing: true as const } : {}), ...flags };
  return { state, run, fixing, shown, head, failed, input };
};

// With the loop's own main inputs, main's state reads what its main machine heard, so a screen's read lists nothing (#1390).
export const readState = async (github: GitHub, repo: string, main?: Input): Promise<MainState & { run: gh.Run | null }> => {
  if (main) {
    const { shown, run } = await decide(main);
    return { ...shown, run };
  }
  const source = oneShot(github, repo);
  try {
    const { shown, run } = await decide(source.first);
    return { ...shown, run };
  } finally {
    await source.stop();
  }
};

export const currentState = async (
  token: string,
  inputs: MainInputs,
  skipped?: (reason: string) => void,
  drawn?: (state: MainState & { run: gh.Run | null }) => void,
  cwd = process.cwd(),
): Promise<MainState & { run: gh.Run | null }> => {
  const { github, repo, statuses } = inputs;
  // Read on every refresh so a broken app config shows in the status rather than falling back to the user.
  const app = await gh.readAppConfig(appConfigFile());
  const { state, run, shown, head, failed, input } = await decide(inputs.first);
  decided('system', 'main', state, input);
  // The screen shows the state before the GO waits for its run, or it reads `checking` for that wait.
  const listed = () => {
    drawn?.({ ...shown, run });
    return inputs.runListed(run?.id, listedWait());
  };
  if (state !== 'STOP') {
    await inputs.statusesStored(state === 'GO' && head !== '' ? head : undefined);
  }
  await systemImplementor({ cwd, github, dispatcher: gh.dispatchClient(token, app), repo, head, lastRun: run, failed, skipped, listed, statuses })[state]();
  return { ...shown, run };
};

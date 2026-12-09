import { setTimeout as sleep } from 'node:timers/promises';
import * as gh from 'twilight-gh';
import { systemState } from 'twilight-system-machine';
import { systemImplementor } from './implementors/system.js';
import { type TestsDueFailure, testsDue as runTestsDue } from './tests-due.js';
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
  progress?: gh.TestsProgress;
  testsDueFailure?: TestsDueFailure;
  // GitHub refused tf's last dispatch of tests on main's head (#1343).
  dispatchFailed?: true;
}

// The tests_due command decides on every tick (#1301).
const askDue = async (cwd: string, run: gh.Run, newCommits: () => Promise<number>) => {
  if (run.status !== 'completed') {
    return { due: false };
  }
  const lastRun = { startedAt: run.startedAt ?? run.createdAt, endedAt: run.updatedAt ?? null, conclusion: run.conclusion ?? null };
  return runTestsDue(cwd, { inProgress: false, lastRun, newCommits: await newCommits() });
};

// What the row flags beside the state: a failed tests_due command, and a dispatch GitHub refused (#1343).
const warningsFor = async (first: Input, state: string, head: string, failure?: TestsDueFailure) => {
  const refused = state === 'GO' && head !== '' && (await first('main.dispatch_failed'));
  return { ...(failure ? { testsDueFailure: failure } : {}), ...(refused ? { dispatchFailed: true as const } : {}) };
};

type MainType =
  | 'main.run'
  | 'main.green_run'
  | 'main.completed_run'
  | 'main.head'
  | 'main.red_issues'
  | 'main.commits_since_run'
  | 'main.fix_passed'
  | 'main.dispatch_failed';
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
const LISTED_WAIT = 30_000;

const inputWait = () => Number(process.env.TF_INPUT_WAIT_MS) || 60_000;

// The loop's main machine reads from one GH that outlives its ticks (#1390), so a tick costs no read of its own.
// A failed poll rejects only until the first value; after it a tick reads the last value heard.
// Its calls, the red issue it files included, go ahead of the agents' in the token's pool (#1848).
export const mainInputs = (shared: GitHub, repo: string, interval: number, changed: () => void) => {
  const github = gh.urgentClient(shared);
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
  const offs = new Map<MainType | 'main.red_fixes', () => void>();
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
    // A pull request that closes a red issue is the fix, so "Main is green" judges it by its own tests. Labeled as it is
    // heard, so a fix opened while tf was down still gets the label. It reads the red issues, so it waits for them (#1587).
    if (type === 'main.red_issues') {
      offs.set(
        'main.red_fixes',
        source.on('main.red_fixes', ({ data }) => gh.labelRunCi(github, repo, data)),
      );
    }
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
    stop: async () => {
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

// The head of main's last green run, which tf runs from when run_from is "green" (#1698). Read from main's own inputs,
// so a new green run reruns what follows it.
export const greenHead = async (signedIn: () => Promise<{ token: string; repo: string }>, inputsFor: (token: string, repo: string) => Promise<MainInputs>) => {
  const { token, repo } = await signedIn();
  const { first } = await inputsFor(token, repo);
  const green = await first('main.green_run');
  return green?.headSha;
};

const decide = async (cwd: string, first: Input) => {
  // Asked with main.run so both pick from one listing of the runs, which takes GitHub about 2s (#1223).
  const greenRun = first('main.green_run');
  greenRun.catch(() => undefined);
  const run = await first('main.run');
  // Only what the machine reaches: a run in progress decides alone, only a failed run asks about the red issue, and only
  // a failed run with new commits asks whether the latest fix passed. With no run, the head marks the first dispatch (#1326).
  const inProgress = run !== null && run.status !== 'completed';
  const red = run !== null && !inProgress && run.conclusion !== 'success';
  const [head, fixing, green] = await Promise.all([inProgress ? '' : first('main.head'), red ? first('main.red_issues') : [], inProgress ? greenRun : null]);
  // With no run to measure from, the machine goes anyway (#1301).
  const asked = run === null ? { due: true } : await askDue(cwd, run, () => first('main.commits_since_run'));
  const testsDue = asked.due;
  const fixPassed = red && head !== run.headSha ? await first('main.fix_passed') : false;
  const state = systemState({ lastRun: run, head, redIssueOpen: fixing.length > 0, fixPassed, testsDue });
  const flags = await warningsFor(first, state, head, asked.failure);
  const shown: MainState =
    run && inProgress
      ? { state, running: gh.runKind(run), started: run.startedAt, typical: (green && gh.duration(green)) ?? undefined, ...flags }
      : { state, fixing, lastRun: run?.id, ...flags };
  return { state, run, fixing, shown, head };
};

// With the loop's own main inputs, main's state reads what its main machine heard, so a screen's read lists nothing (#1390).
export const readState = async (github: GitHub, repo: string, cwd: string, main?: Input): Promise<MainState & { run: gh.Run | null }> => {
  if (main) {
    const { shown, run } = await decide(cwd, main);
    return { ...shown, run };
  }
  const source = oneShot(github, repo);
  try {
    const { shown, run } = await decide(cwd, source.first);
    return { ...shown, run };
  } finally {
    await source.stop();
  }
};

export const currentState = async (
  token: string,
  inputs: MainInputs,
  cwd: string,
  skipped?: (reason: string) => void,
  drawn?: (state: MainState & { run: gh.Run | null }) => void,
): Promise<MainState & { run: gh.Run | null }> => {
  const { github, repo } = inputs;
  // Read on every refresh so a broken app config shows in the status rather than falling back to the user.
  const app = await gh.readAppConfig(appConfigFile());
  const { state, run, shown, head } = await decide(cwd, inputs.first);
  // The screen shows the state before the GO waits for its run, or it reads `checking` for that wait.
  const listed = () => {
    drawn?.({ ...shown, run });
    return inputs.runListed(run?.id, LISTED_WAIT);
  };
  await systemImplementor({ github, dispatcher: gh.dispatchClient(token, app), repo, head, lastRun: run, skipped, listed })[state]();
  return { ...shown, run };
};

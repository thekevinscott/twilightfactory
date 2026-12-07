import * as gh from "twilight-gh";
import { systemState } from "twilight-system-machine";
import { systemImplementor } from "./implementors/system.js";
import { appConfigFile } from "./token.js";

// One tick of the system machine: reads its inputs from GH's main events, decides, and runs the implementor's action (packages/state-machines/system/README.md).
type GitHub = ReturnType<typeof gh.client>;

const HOUR = 60 * 60 * 1000;

export interface MainState {
  state: string;
  running?: gh.Kind;
  // A run in progress: when it started, and the last green run's duration in seconds, for the status row's progress.
  started?: string;
  typical?: number;
  fixing?: number[];
  lastRun?: number;
  progress?: gh.TestsProgress;
}

// Each input is the first event of its type. A failed read rejects, so the status shows the error.
const decide = async (github: GitHub, repo: string) => {
  let failed: (error: unknown) => void = () => undefined;
  const failure = new Promise<never>((_, reject) => { failed = reject; });
  failure.catch(() => undefined);
  const source = new gh.GH({ github, repo, onError: error => failed(error) });
  const first = async <K extends keyof gh.GHEvents>(type: K): Promise<gh.GHEvents[K]> => {
    const values = gh.stream(source, type);
    try {
      const { done, value } = await Promise.race([values.next(), failure]);
      if (done) { throw new Error(`no ${type} event`); }
      return value;
    } finally {
      void values.return?.();
    }
  };
  try {
    // Asked with main.run so both pick from one listing of the runs, which takes GitHub about 2s (#1223).
    const greenRun = first("main.green_run");
    greenRun.catch(() => undefined);
    const run = await first("main.run");
    // Only what the machine reaches: a run in progress decides alone, only a failed run asks about the red issue, and only
    // a failed run with new commits asks whether the latest fix passed.
    const inProgress = run !== null && run.status !== "completed";
    const red = run !== null && !inProgress && run.conclusion !== "success";
    // Due once the last run is over an hour old (#1300); #1299's config will supply it.
    const testsDue = run === null || Date.now() - Date.parse(run.createdAt) >= HOUR;
    // A green run when tests aren't due stops whatever head is.
    const [head, fixing, green] = await Promise.all([
      inProgress || !(red || testsDue) ? "" : first("main.head"),
      red ? first("main.red_issues") : [],
      inProgress ? greenRun : null,
    ]);
    const fixPassed = red && head !== run.headSha ? await gh.fixPassed(github, repo, head) : false;
    const state = systemState({ lastRun: run, head, redIssueOpen: fixing.length > 0, fixPassed, testsDue });
    const shown: MainState =
      run && inProgress ? { state, running: gh.runKind(run), started: run.startedAt, typical: (green && gh.duration(green)) ?? undefined } : { state, fixing, lastRun: run?.id };
    return { state, run, fixing, shown, head };
  } finally {
    await source.stop();
  }
};

export const readState = async (github: GitHub, repo: string): Promise<MainState & { run: gh.Run | null }> => {
  const { shown, run } = await decide(github, repo);
  return { ...shown, run };
};

export const currentState = async (token: string, repo: string, github: GitHub = gh.client(token)): Promise<MainState & { run: gh.Run | null }> => {
  // Read on every refresh so a broken app config shows in the status rather than falling back to the user.
  const app = await gh.readAppConfig(appConfigFile());
  const { state, run, fixing, shown, head } = await decide(github, repo);
  await systemImplementor({ github, dispatcher: gh.dispatchClient(token, app), repo, head, lastRun: run })[state]();
  // A pull request that closes a red issue is the fix, so "Main is green" judges it by its own tests.
  await gh.labelRedFixes(github, repo, fixing);
  return { ...shown, run };
};

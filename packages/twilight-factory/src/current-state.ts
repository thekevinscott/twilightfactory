import * as gh from "twilight-gh";
import { mainStateMachine } from "main-state-machine";
import { type Config, intervals } from "./config.js";
import { appConfigFile } from "./token.js";

// The main machine's run: reads its inputs from GH's main events, decides, and does what the state says (packages/state-machines/system/README.md).
type FailedRun = Pick<gh.Run, "id" | "url" | "headSha">;
type GitHub = ReturnType<typeof gh.client>;

export interface MainState {
  state: string;
  running?: gh.Kind;
  fixing?: number[];
  lastRun?: number;
}

// One run of the machine on GH's main events: each input is the first event of its type, subscribed only when the
// machine asks for it, so GitHub is read no more than before. A failed read rejects, so the status shows the error.
const decide = async (github: GitHub, repo: string, config: Config, dispatching = false) => {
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
  const seen: { run?: gh.Run | null; head?: string; fixing?: number[] } = {};
  try {
    const state = await mainStateMachine({
      lastRun: async () => {
        seen.run = await first("main.run");
        return seen.run;
      },
      lastMeasuredRun: () => first("main.measured_run"),
      head: async () => {
        seen.head = await first("main.head");
        return seen.head;
      },
      openRedIssue: async () => {
        seen.fixing = await first("main.red_issues");
        return seen.fixing.length > 0;
      },
      ...intervals(config),
    });
    const run = seen.run ?? null;
    const shown: MainState = run && run.status !== "completed" ? { state, running: gh.runKind(run) } : { state, fixing: seen.fixing, lastRun: run?.id };
    // GO_MEASURED can be decided before the machine reads head; only a dispatch needs it then.
    const head = seen.head ?? (dispatching && (state === "GO_PLAIN" || state === "GO_MEASURED") ? await first("main.head") : "");
    return { state, run, fixing: seen.fixing ?? [], shown, head };
  } finally {
    await source.stop();
  }
};

export const readState = async (github: GitHub, repo: string, config: Config): Promise<MainState & { run: gh.Run | null }> => {
  const { shown, run } = await decide(github, repo, config);
  return { ...shown, run };
};

export const currentState = async (token: string, repo: string, config: Config, onRed: (run: FailedRun) => Promise<void>): Promise<MainState & { run: gh.Run | null }> => {
  const github = gh.client(token);
  // Read on every refresh so a broken app config shows in the status rather than falling back to the user.
  const app = await gh.readAppConfig(appConfigFile());
  const { state, run, fixing, shown, head } = await decide(github, repo, config, true);
  if (state === "GO_PLAIN" || state === "GO_MEASURED") {
    await gh.dispatchOnce(github, gh.dispatchClient(token, app), repo, head, state === "GO_PLAIN" ? "plain" : "measured");
  }
  // FILE_ISSUE holds until the fixer files its issue; the fixer works out on each refresh whether one is at work.
  if (state === "FILE_ISSUE" && run) { await onRed(run); }
  // Labels with the red issues the state read fetched; none were read while a run is going or main is green.
  await gh.labelRedFixes(github, repo, fixing);
  return { ...shown, run };
};

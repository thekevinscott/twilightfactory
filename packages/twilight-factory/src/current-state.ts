import * as gh from "twilight-gh";
import { twilightStateMachine, type Inputs } from "twilight-state-machine";
import { type Config, intervals } from "./config.js";
import { appConfigFile } from "./token.js";

// The main machine's run: reads its inputs, decides, and does what the state says (docs/state-machines/main.md).
type FailedRun = Pick<gh.Run, "id" | "url" | "headSha">;
type GitHub = ReturnType<typeof gh.client>;

export interface MainState {
  state: string;
  running?: gh.Kind;
  fixing?: number[];
  lastRun?: number;
}

// Reads and decides only, so `tf state` can call it while another tf acts.
const decide = async (github: GitHub, repo: string, config: Config) => {
  let headSha: string | undefined;
  const seen: { lastRun?: gh.Run | null; fixing?: number[] } = {};
  const inputs: Inputs = {
    lastRun: async () => {
      seen.lastRun = await gh.lastRun(github, repo);
      return seen.lastRun;
    },
    lastMeasuredRun: () => gh.lastMeasuredRun(github, repo),
    head: async () => {
      headSha = await gh.head(github, repo);
      return headSha;
    },
    openRedIssue: () => gh.openRedIssues(github, repo).then(issues => { seen.fixing = issues; return issues.length > 0; }),
  };
  const state = await twilightStateMachine({ ...inputs, ...intervals(config) });
  const run = seen.lastRun;
  const shown: MainState = run && run.status !== "completed" ? { state, running: gh.runKind(run) } : { state, fixing: seen.fixing, lastRun: run?.id };
  // GO_MEASURED can be decided before the state machine reads head.
  return { state, run, fixing: seen.fixing ?? [], shown, head: async () => headSha ?? (await inputs.head()) };
};

export const readState = async (github: GitHub, repo: string, config: Config): Promise<MainState> => (await decide(github, repo, config)).shown;

export const currentState = async (token: string, repo: string, config: Config, onRed: (run: FailedRun) => Promise<void>): Promise<MainState> => {
  const github = gh.client(token);
  // Read on every refresh so a broken app config shows in the status rather than falling back to the user.
  const app = await gh.readAppConfig(appConfigFile());
  const { state, run, fixing, shown, head } = await decide(github, repo, config);
  if (state === "GO_PLAIN" || state === "GO_MEASURED") {
    await gh.dispatchOnce(github, gh.dispatchClient(token, app), repo, await head(), state === "GO_PLAIN" ? "plain" : "measured");
  }
  // FILE_ISSUE holds until the fixer files its issue; the fixer works out on each refresh whether one is at work.
  if (state === "FILE_ISSUE" && run) { await onRed(run); }
  // Labels with the red issues the state read fetched; none were read while a run is going or main is green.
  await gh.labelRedFixes(github, repo, fixing);
  return shown;
};

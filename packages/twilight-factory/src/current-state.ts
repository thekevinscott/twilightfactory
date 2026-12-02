// What the state machine decides on each refresh, and what tf does on it.
import * as gh from "twilight-gh";
import { twilightStateMachine, type Inputs } from "twilight-state-machine";
import { type Config, intervals } from "./config.js";
import { appConfigFile } from "./token.js";

type FailedRun = Pick<gh.Run, "id" | "url" | "headSha">;

export const currentState = async (token: string, repo: string, config: Config, onRed: (run: FailedRun, passed?: FailedRun) => Promise<void>): Promise<{ state: string; running?: gh.Kind; fixing?: number[]; lastRun?: number }> => {
  const github = gh.client(token);
  // Read on every refresh so a broken app config shows in the status rather than falling back to the user.
  const app = await gh.readAppConfig(appConfigFile());
  let headSha: string | undefined;
  const seen: { lastRun?: gh.Run | null; fixing?: number[]; passed?: gh.Run | null } = {};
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
    // Read only once lastRun is red. A failed lookup, other than the rate limit, files the failure as plain red.
    passedElsewhere: async () => {
      const red = seen.lastRun;
      if (!red) { return false; }
      seen.passed = await gh.passedElsewhere(github, repo, red).catch((error: unknown) => {
        if (gh.isRateLimit(error)) { throw error; }
        return null;
      });
      return seen.passed !== null;
    },
  };
  const state = await twilightStateMachine({ ...inputs, ...intervals(config) });
  if (state === "GO_PLAIN" || state === "GO_MEASURED") {
    // GO_MEASURED can be decided before the state machine reads head.
    const sha = headSha ?? (await inputs.head());
    await gh.dispatchOnce(github, gh.dispatchClient(token, app), repo, sha, state === "GO_PLAIN" ? "plain" : "measured");
  }
  // FILE_ISSUE and FILE_FLAKE hold until the fixer files its issue; the fixer works out on each refresh whether one is at work.
  const run = seen.lastRun;
  if (state === "FILE_ISSUE" && run) { await onRed(run); }
  if (state === "FILE_FLAKE" && run && seen.passed) { await onRed(run, seen.passed); }
  // Labels with the red issues the state read fetched; none were read while a run is going or main is green.
  await gh.labelRedFixes(github, repo, seen.fixing ?? []);
  return run && run.status !== "completed" ? { state, running: gh.runKind(run) } : { state, fixing: seen.fixing, lastRun: run?.id };
};

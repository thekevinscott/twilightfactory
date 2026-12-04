import type { Implementor } from "twilight-state-machine";
import * as gh from "twilight-gh";
import type { SystemState } from "twilight-system-machine";
import { failedJobsSection } from "../failed-jobs.js";
import { type Action, type GitHub, nothing } from "./action.js";

export interface SystemContext {
  github: GitHub;
  // Dispatches tests.yml, as the GitHub App when one is set up.
  dispatcher: GitHub;
  repo: string;
  head: string;
  lastRun: gh.Run | null;
}

const runLine = (run: gh.Run) => `${gh.WORKFLOW} run ${run.id} on main failed`;

const fileRedIssue = async ({ github, repo, lastRun: run }: SystemContext) => {
  if (!run) { return; }
  const failedJobs = await failedJobsSection(github, repo, run.id);
  // Read last, right before filing: the machine's own read of the red issues can predate an issue filed for this run (#830).
  const filed = await gh.openRedIssueBodies(github, repo);
  if (filed.some(issue => issue.body.startsWith(`${runLine(run)} `))) { return; }
  const body = [
    `${runLine(run)} at ${run.headSha}: ${run.url}`,
    `Conclusion: ${run.conclusion}`,
    ...failedJobs,
  ].join("\n\n");
  await gh.createIssue(github, repo, { title: `main is red at ${run.headSha.slice(0, 7)}`, body, labels: [gh.RED_LABEL, "claim"] });
};

export const systemImplementor = (context: SystemContext): Implementor<SystemState, Action> => ({
  GO: () => gh.dispatchOnce(context.github, context.dispatcher, context.repo, context.head, "plain"),
  STOP: nothing,
  FILE_ISSUE: () => fileRedIssue(context),
});

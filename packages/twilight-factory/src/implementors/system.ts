import type { Implementor } from "twilight-state-machine";
import * as gh from "twilight-gh";
import type { SystemState } from "twilight-system-machine";
import { type Action, type GitHub, nothing } from "./action.js";

export interface SystemContext {
  github: GitHub;
  // Dispatches tests.yml, as the GitHub App when one is set up.
  dispatcher: GitHub;
  repo: string;
  head: string;
  lastRun: gh.Run | null;
}

const jobLines = (jobs: gh.FailedJob[], annotated: gh.JobAnnotations[]) =>
  annotated.map(({ job, conclusion, annotations }) => {
    const failed = jobs.find(({ name }) => name === job);
    const step = failed ? `, in step \`${failed.step}\`${failed.testsRan ? "" : " before its tests ran"}` : "";
    const error = failed?.error ? `: ${failed.error}` : "";
    return [`- ${job}: ${conclusion}${step}${error}`, ...annotations.map(message => `  - ${message}`)].join("\n");
  });

const runLine = (run: gh.Run) => `${gh.WORKFLOW} run ${run.id} on main failed`;

const fileRedIssue = async ({ github, repo, lastRun: run }: SystemContext) => {
  if (!run) { return; }
  // The agent can read the run's logs itself, so a failed lookup only costs the issue its job list.
  const [jobs, annotated] = await Promise.all([gh.failedJobs(github, repo, run.id).catch(() => []), gh.failedJobAnnotations(github, repo, run.id).catch(() => [])]);
  // Read last, right before filing: the machine's own read of the red issues can predate an issue filed for this run (#830).
  const filed = await gh.openRedIssueBodies(github, repo);
  if (filed.some(issue => issue.body.startsWith(`${runLine(run)} `))) { return; }
  const body = [
    `${runLine(run)} at ${run.headSha}: ${run.url}`,
    `Conclusion: ${run.conclusion}`,
    ...(annotated.length > 0 ? ["Failed jobs:", ...jobLines(jobs, annotated)] : []),
  ].join("\n\n");
  await gh.createIssue(github, repo, { title: `main is red at ${run.headSha.slice(0, 7)}`, body, labels: [gh.RED_LABEL, "claim"] });
};

export const systemImplementor = (context: SystemContext): Implementor<SystemState, Action> => ({
  GO: () => gh.dispatchOnce(context.github, context.dispatcher, context.repo, context.head, "plain"),
  STOP: nothing,
  FILE_ISSUE: () => fileRedIssue(context),
});

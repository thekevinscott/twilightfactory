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

// Any filer's issue counts, whatever its wording: one naming the run's URL or its commit (#890).
const namesRun = (run: gh.Run) => (issue: { title: string; body: string }) => {
  const text = `${issue.title}\n${issue.body}`.toLowerCase();
  return new RegExp(`/actions/runs/${run.id}(?!\\d)`).test(text) || text.includes(run.headSha.slice(0, 7).toLowerCase());
};

const fileRedIssue = async ({ github, repo, lastRun: run }: SystemContext) => {
  if (!run) { return; }
  // The agent can read the run's logs itself, so a failed lookup only costs the issue its job list.
  const [jobs, annotated] = await Promise.all([gh.failedJobs(github, repo, run.id).catch(() => []), gh.failedJobAnnotations(github, repo, run.id).catch(() => [])]);
  // Read last, right before filing: the machine's own read of the red issues can predate an issue filed for this run (#830).
  if ((await gh.openRedIssueBodies(github, repo)).some(namesRun(run))) { return; }
  const body = [
    `${runLine(run)} at ${run.headSha}: ${run.url}`,
    `Conclusion: ${run.conclusion}`,
    ...(annotated.length > 0 ? ["Failed jobs:", ...jobLines(jobs, annotated)] : []),
  ].join("\n\n");
  const { number } = await gh.createIssue(github, repo, { title: `main is red at ${run.headSha.slice(0, 7)}`, body, labels: [gh.RED_LABEL, "claim"] });
  // Two filers can each read no issue and both file (#890). The lowest number stays open; the others close.
  const first = Math.min(number, ...(await gh.openRedIssueBodies(github, repo)).filter(namesRun(run)).map(issue => issue.number));
  if (first < number) { await gh.closeDuplicateIssue(github, repo, number, first); }
};

export const systemImplementor = (context: SystemContext): Implementor<SystemState, Action> => ({
  GO: () => gh.dispatchOnce(context.github, context.dispatcher, context.repo, context.head, "plain"),
  STOP: nothing,
  FILE_ISSUE: () => fileRedIssue(context),
});

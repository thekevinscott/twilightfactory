import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as gh from "twilight-gh";
import { agentOwner, pullRequestFollowUp } from "./agent-owner.js";
import { registerAgent } from "./subagents.js";

export const RED_FIXER = "red-fixer";

const systemPrompt = `You fix a red main branch. The last tests.yml run on main failed and no issue labeled \`red\` is open.

1. Read the failed run's logs with \`tf_run_logs\`.
2. File one issue labeled \`red\` with \`tf_issue_create\`. List every failed job tf names below. For a job that failed in a test step, name each failing test and quote the assertion error. For a job that failed before its tests ran, say so, with the step and its error line, and say its specs are unverified. Link the run. This tells tf a fix is under way.
3. Work in your own worktree from the main checkout: \`git worktree add .worktrees/red-<run id> -b red-<run id> origin/main\`. Never switch branches in the main checkout.
4. Reproduce the failure by running only the failing test file locally, with COMPOSE_PROJECT_NAME set to your branch name. Never run the full suite.
5. Fix the cause. Never revert commits.
6. Push, open a PR from \`red-<run id>\` whose body says \`Fixes #<issue>\` with \`tf_pr_create\`, then turn on auto-merge with \`tf_pr_auto_merge\`. tf labels it \`run-ci\` because it closes the red issue.
7. Stop there. Don't dispatch tests.yml yourself: the "Main is green" check dispatches it on each new head of a \`run-ci\` PR. tf watches that run. If it goes red, or you stop before the PR is open, tf brings you back to this conversation with what happened. Then fix it and push to the same branch.`;

interface Run { id: number; url: string; headSha: string }

export type FixPhase = "fixing" | "question" | "waiting" | "completed";

const jobLine = (job: gh.FailedJob) => {
  const line = `- ${job.name}: failed in step \`${job.step}\``;
  if (job.testsRan) { return line; }
  return job.error ? `${line} before its tests ran: ${job.error}` : `${line} before its tests ran`;
};

const jobLines = (jobs: gh.FailedJob[]) => {
  if (jobs.length === 0) { return ""; }
  const unrun = jobs.filter(job => !job.testsRan).map(job => job.name);
  const unverified = unrun.length > 0
    ? `\n\nThe specs in ${unrun.join(", ")} never ran, so they are unverified: they may fail too once the job gets past that step.`
    : "";
  return `\n\nFailed jobs:\n${jobs.map(jobLine).join("\n")}${unverified}`;
};

const task = (run: Run, jobs: gh.FailedJob[] = []) =>
  `Main is red. Failed tests.yml run ${run.id} at ${run.headSha}: ${run.url}${jobLines(jobs)}`;

export const registerRedFixer = (pi: ExtensionAPI): { dispose: () => void } =>
  registerAgent(pi, RED_FIXER, { description: "Files an issue for a failed run on main and pushes a fix.", systemPrompt });

const failed = (run: gh.Run) => run.status === "completed" && (run.conclusion === "failure" || run.conclusion === "timed_out");

const refs = (issues: number[]) => issues.map(issue => `#${issue}`).join(", ");

type GitHub = ReturnType<typeof gh.client>;

const fixerFollowUp = (github: GitHub, repo: string, run: { id: number }, issues: number[]) =>
  pullRequestFollowUp(github, repo, issues, gh.WORKFLOW, `No open pull request fixes ${refs(issues)}. Carry on from where you left off, and open one from red-${run.id}.`);

// pi-subagents resumes only runs of its current session, and each tf start is a new session, so a new fixer takes over.
const takeOver = (run: Run, issues: number[], followUp: string) =>
  `${task(run)}\n\ntf restarted and lost the fixer that was working on this, so you take over. Red issue ${refs(issues)} is already filed; don't file another. ${followUp}`;

// An open fix PR means the fix is under way even when tf has no fixer of its own, as after a restart.
// A failed lookup reads as not under way, which only shows stuck.
// Only asked while tf has no fixer of its own on the run: it is a GraphQL call, which the throttle spaces a second
// apart, so one on every refresh would starve the fixer's own lookups.
export const fixUnderWay = (github: GitHub, repo: string, issues: number[]): Promise<boolean> =>
  issues.length === 0
    ? Promise.resolve(false)
    : gh.fixPullRequest(github, repo, issues).then(pr => pr !== null && !pr.merged, () => false);

const askKevin = (resumes: number) =>
  `tf resumed the fixer ${resumes} times and its fix PR is still not green. Kevin, this needs you.`;

// With no fixer of its own while main is red, as after a restart, tf starts a new one on where the last left off.
export const redFixerOwner = (pi: ExtensionAPI, onChange: () => void) => {
  const owner = agentOwner(pi, RED_FIXER, onChange);
  let fixed: Run | undefined;
  const takeOverFixer = async (cwd: string, github: GitHub, repo: string, issues: number[]) => {
    const run = await gh.lastRun(github, repo);
    if (!(run && failed(run))) { return; }
    const followUp = await fixerFollowUp(github, repo, run, issues);
    if (followUp === undefined || owner.started()) { return; }
    fixed = run;
    await owner.start(cwd, takeOver(run, issues, followUp));
  };
  const resume = (run: Run, github: GitHub, repo: string, issues: number[]) =>
    owner.resume(
      () => fixerFollowUp(github, repo, run, issues),
      async resumes => {
        await Promise.all(issues.map(issue => gh.commentOnIssue(github, repo, issue, askKevin(resumes))));
      },
    );
  return {
    working: owner.working,
    runId: owner.runId,
    // Only while main's last run is still the red one this fixer was started for.
    phase: (lastRun: number | undefined, landed: boolean): FixPhase | undefined => {
      if (!fixed || fixed.id !== lastRun) { return undefined; }
      if (landed) { return "completed"; }
      if (owner.asked()) { return "question"; }
      return owner.working() ? "fixing" : "waiting";
    },
    start: async (cwd: string, run: Run, github: GitHub, repo: string) => {
      fixed = run;
      // The fixer can still read the run's logs itself, so a failed lookup only costs it the summary.
      const jobs = await gh.failedJobs(github, repo, run.id).catch(() => []);
      return owner.start(cwd, task(run, jobs));
    },
    // Called while main is red and its red issue is open.
    tend: (cwd: string, github: GitHub, repo: string, issues: number[], onError: (error: unknown) => void) => {
      owner
        .tend(() => (fixed ? resume(fixed, github, repo, issues) : takeOverFixer(cwd, github, repo, issues)))
        .catch(onError);
    },
  };
};

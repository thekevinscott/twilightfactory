import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as gh from "twilight-gh";
import { registerAgent, resumeAgent, startAgent } from "./subagents.js";

export const RED_FIXER = "red-fixer";

// Resumes after the first session, before tf hands the red issue to Kevin.
export const MAX_RESUMES = 3;

const systemPrompt = `You fix a red main branch. The last tests.yml run on main failed and no issue labeled \`red\` is open.

1. Read the failed run's logs: \`gh run view <run id> --log-failed\`.
2. File one issue labeled \`red\`. List every failed job tf names below. For a job that failed in a test step, name each failing test and quote the assertion error. For a job that failed before its tests ran, say so, with the step and its error line, and say its specs are unverified. Link the run. This tells tf a fix is under way.
3. Work in your own worktree from the main checkout: \`git worktree add .worktrees/red-<run id> -b red-<run id> origin/main\`. Never switch branches in the main checkout.
4. Reproduce the failure by running only the failing test file locally, with COMPOSE_PROJECT_NAME set to your branch name. Never run the full suite.
5. Fix the cause. Never revert commits.
6. Open a PR from \`red-<run id>\` whose body says \`Fixes #<issue>\`, then \`gh pr merge <number> --auto --merge\`. tf labels it \`run-ci\` because it closes the red issue.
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
  registerAgent(pi, RED_FIXER, { description: "Files a red issue for a failed run on main and pushes a fix.", systemPrompt });

const failed = (run: gh.Run) => run.status === "completed" && (run.conclusion === "failure" || run.conclusion === "timed_out");

const refs = (issues: number[]) => issues.map(issue => `#${issue}`).join(", ");

// What to tell a stopped fixer, or nothing while its fix PR is green, merged or still being tested.
const fixerFollowUp = async (github: ReturnType<typeof gh.client>, repo: string, run: { id: number }, issues: number[]): Promise<string | undefined> => {
  // By `Fixes #N`, since a fixer may name its branch something other than red-<run id>.
  const pr = await gh.fixPullRequest(github, repo, issues);
  if (!pr) {
    return `No open pull request fixes ${refs(issues)}. Carry on from where you left off, and open one from red-${run.id}.`;
  }
  if (pr.merged) { return undefined; }
  // A run for an older head is one the fixer has already answered with a push.
  const fixRun = await gh.lastBranchRun(github, repo, pr.branch);
  if (!fixRun || fixRun.headSha !== pr.headSha || !failed(fixRun)) { return undefined; }
  return `The tests.yml run on fix PR #${pr.number} failed: run ${fixRun.id} at ${fixRun.headSha}, ${fixRun.url}. Read \`gh run view ${fixRun.id} --log-failed\`, fix it, and push to ${pr.branch}.`;
};

// pi-subagents resumes only runs of its current session, and each tf start is a new session, so a new fixer takes over.
const takeOver = (run: Run, issues: number[], followUp: string) =>
  `${task(run)}\n\ntf restarted and lost the fixer that was working on this, so you take over. Red issue ${refs(issues)} is already filed; don't file another. ${followUp}`;

const askKevin = (resumes: number) =>
  `tf resumed the red fixer ${resumes} times and its fix PR is still not green. Kevin, this needs you.`;

// tf owns the fixer until its fix PR is green: whenever the fixer stops short of that, tf resumes the same session.
// With no fixer of its own while main is red, as after a restart, tf starts a new one on where the last left off.
export const redFixerOwner = (pi: ExtensionAPI, onChange: () => void) => {
  let fixer: { run: Run; id?: string; live: boolean; resumes: number; asked: boolean } | undefined;
  let busy = false;
  const launch = async (current: NonNullable<typeof fixer>, call: (done: () => void) => Promise<string | undefined>) => {
    current.live = true;
    const done = () => {
      current.live = false;
      onChange();
    };
    const id = await call(done).catch((error: unknown) => {
      done();
      throw error;
    });
    if (id !== undefined) { current.id = id; }
  };
  const takeOverFixer = async (cwd: string, github: ReturnType<typeof gh.client>, repo: string, issues: number[]) => {
    const run = await gh.lastRun(github, repo);
    if (!(run && failed(run))) { return; }
    const followUp = await fixerFollowUp(github, repo, run, issues);
    if (followUp === undefined || fixer) { return; }
    fixer = { run, live: true, resumes: 0, asked: false };
    await launch(fixer, done => startAgent(pi, RED_FIXER, cwd, takeOver(run, issues, followUp), done));
  };
  const resume = async (current: NonNullable<typeof fixer>, id: string, github: ReturnType<typeof gh.client>, repo: string, issues: number[]) => {
    const followUp = await fixerFollowUp(github, repo, current.run, issues);
    if (followUp === undefined) { return; }
    if (current.resumes >= MAX_RESUMES) {
      current.asked = true;
      await Promise.all(issues.map(issue => gh.commentOnIssue(github, repo, issue, askKevin(current.resumes))));
      return;
    }
    current.resumes += 1;
    await launch(current, done => resumeAgent(pi, RED_FIXER, id, followUp, done));
  };
  const tend = async (cwd: string, github: ReturnType<typeof gh.client>, repo: string, issues: number[]) => {
    const current = fixer;
    if (busy || current?.live || current?.asked) { return; }
    busy = true;
    try {
      if (!current) {
        await takeOverFixer(cwd, github, repo, issues);
      } else if (current.id !== undefined) {
        await resume(current, current.id, github, repo, issues);
      }
    } finally {
      busy = false;
    }
  };
  return {
    working: () => fixer?.live ?? false,
    // The fixer's latest run, kept after it stops so it can still be opened.
    runId: () => fixer?.id,
    // Only while main's last run is still the red one this fixer was started for.
    phase: (lastRun: number | undefined, landed: boolean): FixPhase | undefined => {
      if (!fixer || fixer.run.id !== lastRun) { return undefined; }
      if (landed) { return "completed"; }
      if (fixer.asked) { return "question"; }
      return fixer.live ? "fixing" : "waiting";
    },
    start: async (cwd: string, run: Run, github: ReturnType<typeof gh.client>, repo: string) => {
      fixer = { run, live: true, resumes: 0, asked: false };
      // The fixer can still read the run's logs itself, so a failed lookup only costs it the summary.
      const jobs = await gh.failedJobs(github, repo, run.id).catch(() => []);
      return launch(fixer, done => startAgent(pi, RED_FIXER, cwd, task(run, jobs), done));
    },
    // Called while main is red and its red issue is open.
    tend: (cwd: string, github: ReturnType<typeof gh.client>, repo: string, issues: number[], onError: (error: unknown) => void) => {
      tend(cwd, github, repo, issues).catch(onError);
    },
  };
};

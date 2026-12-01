import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as gh from "twilight-gh";
import { existsSync } from "node:fs";
import { MAX_RESUMES, pullRequestFollowUp } from "./agent-owner.js";
import { agentWorktree, alive, ensureWorktree, idle, markActive, stopIn } from "./agent-worktree.js";
import { registerAgent, startAgent } from "./subagents.js";

export const RED_FIXER = "red-fixer";

const systemPrompt = `You fix a red main branch. The last tests.yml run on main failed and no issue labeled \`red\` is open.

1. Read the failed run's logs with \`tf_run_logs\`.
2. File one issue labeled \`red\` with \`tf_issue_create\`. List every failed job tf names below. For a job that failed in a test step, name each failing test and quote the assertion error. For a job that failed before its tests ran, say so, with the step and its error line, and say its specs are unverified. Link the run. This tells tf a fix is under way.
3. You start in your own worktree, on branch \`red-<run id>\` from origin/main. Work there. Never switch branches in the main checkout.
4. Reproduce the failure by running only the failing test file locally, with COMPOSE_PROJECT_NAME set to your branch name. Never run the full suite.
5. Fix the cause. Never revert commits.
6. Push, open a PR from \`red-<run id>\` whose body says \`Fixes #<issue>\` with \`tf_pr_create\`, then turn on auto-merge with \`tf_pr_auto_merge\`. tf labels it \`run-ci\` because it closes the red issue.
7. Stop there. Don't dispatch tests.yml yourself: the "Main is green" check dispatches it on each new head of a \`run-ci\` PR. tf watches that run. If it fails, or you stop before the PR is open, tf starts a new fixer in this worktree and tells it what happened.`;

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

// Each new fixer is a fresh agent in the last one's worktree; it learns where things stand from the follow-up.
const takeOver = (run: Run, issues: number[], followUp: string) =>
  `${task(run)}\n\nThe fixer before you stopped before this was done, so you take over in its worktree. Red issue ${refs(issues)} is already filed; don't file another. ${followUp}`;

// tf's comments on the red issue are the count of fixers it started there, so a restart keeps it.
const RESUMED = "<!-- tf:resumed -->";
const ASKED = "<!-- tf:asked -->";
const resumedNote = (resumes: number) => `tf started a new fixer on this issue (${resumes} of ${MAX_RESUMES}).\n\n${RESUMED}`;
const askKevin = `tf started a new fixer ${MAX_RESUMES} times and its fix PR is still not green. Kevin, this needs you.\n\n${ASKED}`;
const marked = (comments: string[], marker: string) => comments.filter(body => body.includes(marker)).length;

const comment = (github: GitHub, repo: string, issues: number[], body: string) =>
  Promise.all(issues.map(issue => gh.commentOnIssue(github, repo, issue, body)));

// Everything is read from the fixer's worktree, the processes in it and the red issue, so a restart changes nothing.
// What it keeps is for the screen only: the phase last derived and the run to open in the inspector.
export const redFixerOwner = (pi: ExtensionAPI, onChange: () => void) => {
  const starting = new Set<string>();
  let busy = false;
  let inspect: string | undefined;
  let shown: { run: number; phase: FixPhase } | undefined;
  const show = (run: Run, phase: FixPhase) => {
    shown = { run: run.id, phase };
  };
  const launch = async (dir: string, text: string) => {
    starting.add(dir);
    await markActive(dir);
    const done = () => {
      starting.delete(dir);
      if (shown?.phase === "fixing") { shown.phase = "waiting"; }
      onChange();
    };
    const id = await startAgent(pi, RED_FIXER, dir, text, done).catch((error: unknown) => {
      done();
      throw error;
    });
    if (id !== undefined) { inspect = id; }
  };
  // A fixer that changed nothing in its worktree for too long is stopped; the next refresh replaces it.
  const atWork = async (dir: string) => {
    if (!(await alive(dir))) { return starting.has(dir); }
    if (await idle(dir)) { await stopIn(dir); }
    return true;
  };
  const once = async (work: () => Promise<void>) => {
    if (busy) { return; }
    busy = true;
    try {
      await work();
    } finally {
      busy = false;
    }
  };
  // Until the issue is filed. A fixer that ended without filing it gets a new one once its worktree has sat idle.
  const fileIssue = async (cwd: string, run: Run, github: GitHub, repo: string) => {
    const branch = `red-${run.id}`;
    const dir = await agentWorktree(cwd, branch);
    if (existsSync(dir) && ((await atWork(dir)) || !(await idle(dir)))) {
      show(run, starting.has(dir) || (await alive(dir)) ? "fixing" : "waiting");
      return;
    }
    await ensureWorktree(cwd, dir, branch);
    // The fixer can still read the run's logs itself, so a failed lookup only costs it the summary.
    const jobs = await gh.failedJobs(github, repo, run.id).catch(() => []);
    show(run, "fixing");
    await launch(dir, task(run, jobs));
  };
  const tendIssue = async (cwd: string, github: GitHub, repo: string, issues: number[]) => {
    const run = await gh.lastRun(github, repo);
    if (!(run && failed(run))) { return; }
    const dir = await agentWorktree(cwd, `red-${run.id}`);
    if (existsSync(dir) && (await atWork(dir))) {
      show(run, "fixing");
      return;
    }
    const followUp = await fixerFollowUp(github, repo, run, issues);
    if (followUp === undefined) {
      show(run, "waiting");
      return;
    }
    const comments = await Promise.all(issues.map(issue => gh.issueComments(github, repo, issue)));
    if (comments.some(bodies => marked(bodies, ASKED) > 0)) {
      show(run, "question");
      return;
    }
    const resumes = Math.max(0, ...comments.map(bodies => marked(bodies, RESUMED)));
    if (resumes >= MAX_RESUMES) {
      await comment(github, repo, issues, askKevin);
      show(run, "question");
      return;
    }
    await comment(github, repo, issues, resumedNote(resumes + 1));
    await ensureWorktree(cwd, dir, `red-${run.id}`);
    show(run, "fixing");
    await launch(dir, takeOver(run, issues, followUp));
  };
  return {
    working: () => starting.size > 0 || shown?.phase === "fixing",
    runId: () => inspect,
    // Only while main's last run is still the red one the fixer works on.
    phase: (lastRun: number | undefined, landed: boolean): FixPhase | undefined => {
      if (!shown || shown.run !== lastRun) { return undefined; }
      return landed ? "completed" : shown.phase;
    },
    // Called on every refresh while main is red and no red issue is open.
    start: (cwd: string, run: Run, github: GitHub, repo: string) => once(() => fileIssue(cwd, run, github, repo)),
    // Called on every refresh while main is red and its red issue is open.
    tend: (cwd: string, github: GitHub, repo: string, issues: number[], onError: (error: unknown) => void) =>
      once(() => tendIssue(cwd, github, repo, issues)).catch(onError),
  };
};

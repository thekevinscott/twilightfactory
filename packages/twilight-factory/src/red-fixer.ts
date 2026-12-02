import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as gh from "twilight-gh";
import { existsSync } from "node:fs";
import { agentOwner, pullRequestFollowUp } from "./agent-owner.js";
import { agentWorktree, ensureWorktree } from "./agent-worktree.js";
import { registerAgent } from "./subagents.js";

export const RED_FIXER = "red-fixer";

const systemPrompt = `You fix a red main branch. The last tests.yml run on main failed and no issue labeled \`red\` is open.

1. Read the failed run's logs with \`tf_run_logs\`.
2. File one issue labeled \`red\` with \`tf_issue_create\`. List every failed job tf names below. For a job that failed in a test step, name each failing test and quote the assertion error. For a job that failed before its tests ran, say so, with the step and its error line, and say its specs are unverified. Link the run. This tells tf a fix is under way.
3. You start in your own worktree, on branch \`red-<run id>\` from origin/main. Work there. Never switch branches in the main checkout.
4. Reproduce the failure by running only the failing test file locally, with COMPOSE_PROJECT_NAME set to your branch name. Never run the full suite.
5. Fix the cause. Never revert commits.
6. Push, open a PR from \`red-<run id>\` whose body says \`Fixes #<issue>\` with \`tf_pr_create\`, then turn on auto-merge with \`tf_pr_auto_merge\`. tf labels it \`run-ci\` because it closes the red issue. If the change touches the state machine or adds stored state, don't ask first: open the PR as a draft with \`Needs Kevin's approval: changes the state machine\` (or \`adds stored state\`) at the top of the body, skip \`tf_pr_auto_merge\`, and Kevin approves it on the PR.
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

// The same code passed in another run, so what failed is a flake (#437). Retrying it would only hide it.
const flakeTask = (run: Run, passed: Run, jobs: gh.FailedJob[] = []) =>
  `Main is red with a flake. Failed tests.yml run ${run.id} at ${run.headSha}: ${run.url}${jobLines(jobs)}

The same code passed in tests.yml run ${passed.id} at ${passed.headSha}: ${passed.url}

So the failure is a flake. Title the red issue "Flake: <the failing test>" and link both runs in it. The fix is the flake's root cause, such as a race or a timing assumption; don't just raise a timeout or retry. Don't expect the failure to reproduce on the first local run: run the failing test file several times.`;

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

// Everything is read from the fixer's worktree, the processes in it and the red issue, so a restart changes nothing.
// What it keeps is for the screen only: the phase last derived and the run to open in the inspector.
export const redFixerOwner = (pi: ExtensionAPI, onChange: () => void) => {
  let shown: { run: number; dir: string; phase: FixPhase } | undefined;
  const owner = agentOwner(pi, RED_FIXER, dir => {
    if (shown?.dir === dir && shown.phase === "fixing") { shown.phase = "waiting"; }
    onChange();
  });
  const show = (run: Run, dir: string, phase: FixPhase) => {
    shown = { run: run.id, dir, phase };
  };
  const atWork = async (dir: string) => existsSync(dir) && (await owner.atWork(dir));
  // Until the issue is filed. A fixer that ended without filing it, as on a usage limit, gets a new one at once (#429).
  const fileIssue = async (cwd: string, run: Run, github: GitHub, repo: string, passed?: Run) => {
    const branch = `red-${run.id}`;
    const dir = await agentWorktree(cwd, branch);
    if (await atWork(dir)) {
      show(run, dir, "fixing");
      return;
    }
    await ensureWorktree(cwd, dir, branch);
    // The fixer can still read the run's logs itself, so a failed lookup only costs it the summary.
    const jobs = await gh.failedJobs(github, repo, run.id).catch(() => []);
    show(run, dir, "fixing");
    await owner.launch(dir, passed ? flakeTask(run, passed, jobs) : task(run, jobs));
  };
  const tendIssue = async (cwd: string, github: GitHub, repo: string, issues: number[]) => {
    const run = await gh.lastRun(github, repo);
    if (!(run && failed(run))) { return; }
    const branch = `red-${run.id}`;
    const dir = await agentWorktree(cwd, branch);
    if (await atWork(dir)) {
      show(run, dir, "fixing");
      return;
    }
    const followUp = await fixerFollowUp(github, repo, run, issues);
    if (followUp === undefined) {
      show(run, dir, "waiting");
      return;
    }
    const phase = await owner.takeOver(github, repo, issues, "fixer", async () => {
      await ensureWorktree(cwd, dir, branch);
      show(run, dir, "fixing");
      await owner.launch(dir, takeOver(run, issues, followUp));
    });
    if (phase === "question") { show(run, dir, phase); }
  };
  return {
    working: () => (shown !== undefined && owner.starting(shown.dir)) || shown?.phase === "fixing",
    runId: () => shown && owner.runId(shown.dir),
    // Whether a fixer worked here: its worktree is left. With none, as after a restart elsewhere, no fixer is shown.
    attached: () => shown !== undefined && existsSync(shown.dir),
    // Only while main's last run is still the red one the fixer works on.
    phase: (lastRun: number | undefined, landed: boolean): FixPhase | undefined => {
      if (!shown || shown.run !== lastRun) { return undefined; }
      return landed ? "completed" : shown.phase;
    },
    // Called on every refresh while main is red and no red issue is open; `passed` is a run that passed on the same code.
    start: (cwd: string, run: Run, github: GitHub, repo: string, passed?: Run) =>
      owner.once(RED_FIXER, () => fileIssue(cwd, run, github, repo, passed)),
    // Called on every refresh while main is red and its red issue is open.
    tend: (cwd: string, github: GitHub, repo: string, issues: number[], onError: (error: unknown) => void) =>
      owner.once(RED_FIXER, () => tendIssue(cwd, github, repo, issues)).catch(onError),
  };
};

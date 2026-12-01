import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as gh from "twilight-gh";
import { registerAgent, resumeAgent, startAgent } from "./subagents.js";

export const RED_FIXER = "red-fixer";

// Resumes after the first session, before tf hands the red issue to Kevin.
export const MAX_RESUMES = 3;

const systemPrompt = `You fix a red main branch. The last tests.yml run on main failed and no issue labeled \`red\` is open.

1. Read the failed run's logs: \`gh run view <run id> --log-failed\`.
2. File one issue labeled \`red\`. Name each failing test, link the run, and quote the assertion error. This tells tf a fix is under way.
3. Work in your own worktree from the main checkout: \`git worktree add .worktrees/red-<run id> -b red-<run id> origin/main\`. Never switch branches in the main checkout.
4. Reproduce the failure by running only the failing test file locally, with COMPOSE_PROJECT_NAME set to your branch name. Never run the full suite.
5. Fix the cause. Never revert commits.
6. Open a PR from \`red-<run id>\` whose body says \`Fixes #<issue>\`, then \`gh pr merge <number> --auto --merge\`. tf labels it \`run-ci\` because it closes the red issue.
7. Stop there. Don't dispatch tests.yml yourself: the "Main is green" check dispatches it on each new head of a \`run-ci\` PR. tf watches that run. If it goes red, or you stop before the PR is open, tf brings you back to this conversation with what happened. Then fix it and push to the same branch.`;

interface Run { id: number; url: string; headSha: string }

export type FixPhase = "fixing" | "question" | "waiting" | "completed";

const task = (run: Run) =>
  `Main is red. Failed tests.yml run ${run.id} at ${run.headSha}: ${run.url}`;

export const registerRedFixer = (pi: ExtensionAPI): { dispose: () => void } =>
  registerAgent(pi, RED_FIXER, { description: "Files a red issue for a failed run on main and pushes a fix.", systemPrompt });

const failed = (run: gh.Run) => run.status === "completed" && (run.conclusion === "failure" || run.conclusion === "timed_out");

// What to tell a stopped fixer, or nothing while its fix PR is green, merged or still being tested.
const fixerFollowUp = async (github: ReturnType<typeof gh.client>, repo: string, run: { id: number }): Promise<string | undefined> => {
  const branch = `red-${run.id}`;
  const pr = await gh.branchPullRequest(github, repo, branch);
  if (!pr) {
    return `You stopped without an open pull request from ${branch}. Carry on from where you left off, and open the PR.`;
  }
  if (pr.merged) { return undefined; }
  // A run for an older head is one the fixer has already answered with a push.
  const fixRun = await gh.lastBranchRun(github, repo, branch);
  if (!fixRun || fixRun.headSha !== pr.headSha || !failed(fixRun)) { return undefined; }
  return `The tests.yml run on your fix PR #${pr.number} failed: run ${fixRun.id} at ${fixRun.headSha}, ${fixRun.url}. Read \`gh run view ${fixRun.id} --log-failed\`, fix it, and push to ${branch}.`;
};

const askKevin = (resumes: number) =>
  `tf resumed the red fixer ${resumes} times and its fix PR is still not green. Kevin, this needs you.`;

// tf owns the fixer until its fix PR is green: whenever the fixer stops short of that, tf resumes the same session.
export const redFixerOwner = (pi: ExtensionAPI, onChange: () => void) => {
  let fixer: { run: Run; id?: string; live: boolean; busy: boolean; resumes: number; asked: boolean } | undefined;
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
  const tend = async (github: ReturnType<typeof gh.client>, repo: string, issues: number[]) => {
    const current = fixer;
    if (!current || current.live || current.busy || current.asked || current.id === undefined) { return; }
    const { id } = current;
    current.busy = true;
    try {
      const followUp = await fixerFollowUp(github, repo, current.run);
      if (followUp === undefined) { return; }
      if (current.resumes >= MAX_RESUMES) {
        current.asked = true;
        await Promise.all(issues.map(issue => gh.commentOnIssue(github, repo, issue, askKevin(current.resumes))));
        return;
      }
      current.resumes += 1;
      await launch(current, done => resumeAgent(pi, RED_FIXER, id, followUp, done));
    } finally {
      current.busy = false;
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
    start: (cwd: string, run: Run) => {
      fixer = { run, live: true, busy: false, resumes: 0, asked: false };
      return launch(fixer, done => startAgent(pi, RED_FIXER, cwd, task(run), done));
    },
    // Called while main is red and its red issue is open.
    tend: (github: ReturnType<typeof gh.client>, repo: string, issues: number[], onError: (error: unknown) => void) => {
      tend(github, repo, issues).catch(onError);
    },
  };
};

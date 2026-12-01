import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as gh from "twilight-gh";
import { agentOwner, pullRequestFollowUp, roundsOnIssues } from "./agent-owner.js";
import { registerAgent } from "./subagents.js";

export const RED_FIXER = "red-fixer";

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

const refs = (issues: number[]) => issues.map(issue => `#${issue}`).join(", ");

type GitHub = ReturnType<typeof gh.client>;

const fixerFollowUp = (github: GitHub, repo: string, run: { id: number }, issues: number[]) =>
  pullRequestFollowUp(github, repo, issues, gh.WORKFLOW, `No open pull request fixes ${refs(issues)}. Carry on from where you left off, and open one from red-${run.id}.`);

// pi-subagents resumes only runs of its current session, and each tf start is a new session, so a new fixer takes over.
const takeOver = (run: Run, issues: number[], followUp: string) =>
  `${task(run)}\n\ntf restarted and lost the fixer that was working on this, so you take over. Red issue ${refs(issues)} is already filed; don't file another. ${followUp}`;

const askKevin = (resumes: number) =>
  `tf resumed the red fixer ${resumes} times and its fix PR is still not green. Kevin, this needs you.`;

// With no fixer of its own while main is red, as after a restart, tf starts a new one on where the last left off.
export const redFixerOwner = (pi: ExtensionAPI, onChange: () => void) => {
  const owner = agentOwner(pi, RED_FIXER, onChange);
  let fixed: Run | undefined;
  const takeOverFixer = async (cwd: string, github: GitHub, repo: string, issues: number[]) => {
    const run = await gh.lastRun(github, repo);
    if (!(run && failed(run))) { return; }
    const followUp = await fixerFollowUp(github, repo, run, issues);
    if (followUp === undefined || owner.started()) { return; }
    await owner.takeOver(cwd, takeOver(run, issues, followUp), roundsOnIssues(github, repo, issues, askKevin)).finally(() => {
      if (owner.started()) { fixed = run; }
    });
  };
  const resume = (run: Run, github: GitHub, repo: string, issues: number[]) =>
    owner.resume(() => fixerFollowUp(github, repo, run, issues), roundsOnIssues(github, repo, issues, askKevin));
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
    start: (cwd: string, run: Run) => {
      fixed = run;
      return owner.start(cwd, task(run));
    },
    // Called while main is red and its red issue is open.
    tend: (cwd: string, github: GitHub, repo: string, issues: number[], onError: (error: unknown) => void) => {
      owner
        .tend(() => (fixed ? resume(fixed, github, repo, issues) : takeOverFixer(cwd, github, repo, issues)))
        .catch(onError);
    },
  };
};

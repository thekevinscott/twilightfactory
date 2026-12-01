import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import * as gh from "twilight-gh";
import { agentOwner, pullRequestFollowUp } from "./agent-owner.js";
import { githubRepo } from "./github-repo.js";
import type { IssueAgent } from "./issue-view.js";
import { openAgent, registerAgent } from "./subagents.js";
import { githubToken } from "./token.js";

export const ISSUE_AGENT = "issue-agent";

const systemPrompt = `You work one GitHub issue through to a pull request that fixes it.

1. Read the issue and its comments: \`gh issue view <number> --comments\`. Follow the repository's AGENTS.md.
2. Work in your own worktree from the main checkout: \`git worktree add .worktrees/issue-<number> -b issue-<number> origin/main\`. Never switch branches in the main checkout.
3. Open a PR whose body says \`Fixes #<number>\`, then \`gh pr merge <pr number> --auto --merge\`.
4. Check it with \`gh workflow run ${gh.PR_WORKFLOW} --ref <branch>\`.
5. Stop there. tf watches the PR. If its ${gh.PR_WORKFLOW} run goes red, or you stop before the PR is open, tf brings you back to this conversation with what happened. Then fix it and push to the same branch.`;

export const registerIssueAgent = (pi: ExtensionAPI): { dispose: () => void } =>
  registerAgent(pi, ISSUE_AGENT, { description: "Works one issue through to a pull request that fixes it.", systemPrompt });

type GitHub = ReturnType<typeof gh.client>;

const task = (repo: string, issue: number) => `Work on issue #${issue}: https://github.com/${repo}/issues/${issue}`;

const askKevin = (resumes: number) =>
  `tf resumed the agent on this issue ${resumes} times and its PR is still not green. Kevin, this needs you.`;

// One agent per issue, kept for the session so a second dispatch on the same issue does nothing.
export const issueAgents = (pi: ExtensionAPI, onAnyChange: () => void) => {
  const agents = new Map<number, ReturnType<typeof agentOwner>>();
  // Open drilldowns follow their issue's agent as it starts and stops.
  const listeners = new Set<() => void>();
  const onChange = () => {
    onAnyChange();
    for (const listener of listeners) { listener(); }
  };
  return {
    onChange: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    working: () => [...agents].filter(([, agent]) => agent.working()).map(([issue]) => issue),
    // Undefined while the issue has no agent; a merged PR, which makes it "completed", is the caller's to know.
    phase: (issue: number): "fixing" | "question" | "waiting" | undefined => {
      const agent = agents.get(issue);
      if (!agent) { return undefined; }
      if (agent.working()) { return "fixing"; }
      return agent.asked() ? "question" : "waiting";
    },
    runId: (issue: number) => agents.get(issue)?.runId(),
    dispatch: (cwd: string, repo: string, issue: number) => {
      if (agents.has(issue)) { return Promise.resolve(); }
      const agent = agentOwner(pi, ISSUE_AGENT, onChange);
      agents.set(issue, agent);
      onChange();
      // One that failed to start can be dispatched again.
      return agent.start(cwd, task(repo, issue)).catch((error: unknown) => {
        agents.delete(issue);
        throw error;
      });
    },
    tend: (github: GitHub, repo: string, onError: (error: unknown) => void) => {
      for (const [issue, agent] of agents) {
        const followUp = () =>
          pullRequestFollowUp(github, repo, [issue], gh.PR_WORKFLOW, `No open pull request fixes #${issue}. Carry on from where you left off, and open one that says \`Fixes #${issue}\`.`);
        const ask = (resumes: number) => gh.commentOnIssue(github, repo, issue, askKevin(resumes));
        agent.tend(() => agent.resume(followUp, ask)).catch(onError);
      }
    },
  };
};

export const drilldownAgent = (
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  agents: ReturnType<typeof issueAgents>,
  issue: number,
  dispatch: () => void,
): IssueAgent => {
  let merged = false;
  return {
    phase: () => {
      const phase = agents.phase(issue);
      return phase === "waiting" && merged ? "completed" : phase;
    },
    pullRequest: async () => {
      const pr = await gh.fixPullRequest(gh.client(await githubToken(() => undefined)), await githubRepo(ctx.cwd), [issue]);
      merged = pr?.merged ?? false;
      return pr?.number;
    },
    dispatch,
    open: async () => {
      const id = agents.runId(issue);
      if (id === undefined) { return; }
      await openAgent(pi, ctx, id).catch((error: unknown) =>
        ctx.ui.notify(`tf: ${error instanceof Error ? error.message : String(error)}`, "warning"),
      );
    },
    onChange: agents.onChange,
  };
};

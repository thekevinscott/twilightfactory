import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as gh from "twilight-gh";
import { agentOwner, pullRequestFollowUp, roundsInMemory } from "./agent-owner.js";
import { registerAgent } from "./subagents.js";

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
export const issueAgents = (pi: ExtensionAPI, onChange: () => void) => {
  const agents = new Map<number, ReturnType<typeof agentOwner>>();
  const counts = new Map<number, { resumes: number }>();
  return {
    working: () => [...agents].filter(([, agent]) => agent.working()).map(([issue]) => issue),
    dispatch: (cwd: string, repo: string, issue: number) => {
      if (agents.has(issue)) { return Promise.resolve(); }
      const agent = agentOwner(pi, ISSUE_AGENT, onChange);
      agents.set(issue, agent);
      counts.set(issue, { resumes: 0 });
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
        const ask = async (resumes: number) => {
          await gh.commentOnIssue(github, repo, issue, askKevin(resumes));
        };
        const rounds = roundsInMemory(counts.get(issue) ?? { resumes: 0 }, ask);
        agent.tend(() => agent.resume(followUp, rounds)).catch(onError);
      }
    },
  };
};

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import * as gh from "twilight-gh";
import { existsSync } from "node:fs";
import type { AgentDefinition, StartAgent } from "./agent-host.js";
import { type AgentPhase, agentOwner, pullRequestFollowUp } from "./agent-owner.js";
import { agentWorktree, ensureWorktree } from "./agent-worktree.js";
import { githubRepo } from "./github-repo.js";
import type { IssueAgent } from "./issue-view.js";
import { embedAgent, openAgent, registerAgent } from "./subagents.js";
import { githubToken } from "./token.js";
import { worktrees } from "./worktrees.js";

export const ISSUE_AGENT = "issue-agent";

const systemPrompt = `You work one GitHub issue through to a pull request that fixes it.

1. Read the issue and its comments with \`tf_issue_view\`. Follow the repository's AGENTS.md.
2. You start in your own worktree, on branch \`issue-<number>\` from origin/main. Work there. Never switch branches in the main checkout.
3. Push, open a PR whose body says \`Fixes #<number>\` with \`tf_pr_create\`, then turn on auto-merge with \`tf_pr_auto_merge\`. If the change touches the state machine or adds stored state, don't ask first: open the PR as a draft with \`Needs Kevin's approval: changes the state machine\` (or \`adds stored state\`) at the top of the body, skip \`tf_pr_auto_merge\`, and Kevin approves it on the PR.
4. Check it with \`tf_pr_tests\` on your branch.
5. Stop there. tf watches the PR. If its ${gh.PR_WORKFLOW} run goes red, or you stop before the PR is open, tf starts a new agent in this worktree and tells it what happened.`;

export const issueAgent: AgentDefinition = { name: ISSUE_AGENT, description: "Works one issue through to a pull request that fixes it.", systemPrompt };

export const registerIssueAgent = (pi: ExtensionAPI): { dispose: () => void } => registerAgent(pi, ISSUE_AGENT, issueAgent);

type GitHub = ReturnType<typeof gh.client>;

const task = (repo: string, issue: number) => `Work on issue #${issue}: https://github.com/${repo}/issues/${issue}`;

// Each new agent is a fresh one in the last one's worktree; it learns where things stand from the follow-up.
const takeOver = (repo: string, issue: number, followUp: string) =>
  `${task(repo, issue)}\n\nThe agent before you stopped before this was done, so you take over in its worktree. ${followUp}`;

const BRANCH = /^issue-(?<issue>\d+)$/;
const branchOf = (issue: number) => `issue-${issue}`;

// An issue has an agent while tf's worktree issue-<N> exists, so a restart picks every one of them up again.
const agentIssues = async (cwd: string) => {
  const found: { issue: number; dir: string }[] = [];
  const all = await worktrees(cwd);
  for (const { path: dir, branch } of all) {
    const issue = Number(branch?.match(BRANCH)?.groups?.issue);
    if (issue && dir === (await agentWorktree(cwd, branchOf(issue)))) { found.push({ issue, dir }); }
  }
  return found;
};

// What it keeps is for the screen only: each issue's worktree and the phase last derived.
export const issueAgents = (startAgent: StartAgent, onAnyChange: () => void) => {
  const shown = new Map<number, { dir: string; phase: AgentPhase }>();
  // Open drilldowns follow their issue's agent as it starts and stops.
  const listeners = new Set<() => void>();
  const onChange = () => {
    onAnyChange();
    for (const listener of listeners) { listener(); }
  };
  const show = (issue: number, dir: string, phase: AgentPhase) => {
    const changed = shown.get(issue)?.phase !== phase;
    shown.set(issue, { dir, phase });
    if (changed) { onChange(); }
  };
  const owner = agentOwner(startAgent, ISSUE_AGENT, dir => {
    for (const entry of shown.values()) {
      if (entry.dir === dir && entry.phase === "fixing") { entry.phase = "waiting"; }
    }
    onChange();
  });
  // One open PR per issue: the newest ready one stays, as it is the one tf follows. Drafts wait on Kevin, so tf leaves them.
  const closeSuperseded = async (github: GitHub, repo: string, issue: number) => {
    const [kept, ...older] = (await gh.issuePullRequests(github, repo, issue)).filter(pr => !(pr.merged || pr.draft));
    for (const pr of older) {
      await gh.closePullRequest(github, repo, pr.number, `tf keeps one open pull request per issue: #${kept?.number} is the newer one that fixes #${issue}, so this one closes.`);
    }
  };
  const tendIssue = async (github: GitHub, repo: string, issue: number, dir: string) => {
    await closeSuperseded(github, repo, issue);
    if (await owner.atWork(dir)) {
      show(issue, dir, "fixing");
      return;
    }
    const followUp = await pullRequestFollowUp(github, repo, [issue], gh.PR_WORKFLOW, `No open pull request fixes #${issue}. Carry on from where you left off, and open one that says \`Fixes #${issue}\`.`);
    if (followUp === undefined) {
      show(issue, dir, "waiting");
      return;
    }
    const phase = await owner.takeOver(github, repo, [issue], "agent", async () => {
      show(issue, dir, "fixing");
      await owner.launch(dir, takeOver(repo, issue, followUp));
    });
    if (phase === "question") { show(issue, dir, phase); }
  };
  return {
    onChange: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    working: () => [...shown].filter(([, { dir, phase }]) => phase === "fixing" || owner.starting(dir)).map(([issue]) => issue),
    // Undefined while the issue has no agent; a merged PR, which makes it "completed", is the caller's to know.
    phase: (issue: number): AgentPhase | undefined => shown.get(issue)?.phase,
    runId: (issue: number) => {
      const entry = shown.get(issue);
      return entry && owner.runId(entry.dir);
    },
    // Issues whose agent is stopped on a question for Kevin.
    asking: () => [...shown].filter(([, { phase }]) => phase === "question").map(([issue]) => issue),
    // An issue whose worktree exists already has an agent, at work or about to be replaced; one with an open or merged
    // fix PR is already fixed, or being fixed elsewhere. Resolves true when it started one.
    dispatch: async (cwd: string, github: GitHub, repo: string, issue: number) =>
      (await owner.once(branchOf(issue), async () => {
        const dir = await agentWorktree(cwd, branchOf(issue));
        if (existsSync(dir)) { return false; }
        if ((await gh.issuePullRequests(github, repo, issue)).length > 0) { return false; }
        await ensureWorktree(cwd, dir, branchOf(issue));
        show(issue, dir, "fixing");
        await owner.launch(dir, task(repo, issue));
        return true;
      })) ?? false,
    tend: async (cwd: string, github: GitHub, repo: string, onError: (error: unknown) => void) => {
      const found = await agentIssues(cwd).catch((error: unknown) => {
        onError(error);
        return [];
      });
      const before = shown.size;
      for (const [issue, { dir }] of shown) {
        if (!(owner.starting(dir) || found.some(entry => entry.issue === issue))) { shown.delete(issue); }
      }
      // So a row whose worktree is gone drops its 🙋 (#514).
      if (shown.size < before) { onChange(); }
      await Promise.all(found.map(({ issue, dir }) => owner.once(branchOf(issue), () => tendIssue(github, repo, issue, dir)).catch(onError)));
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
    // The run, while the agent works on the issue.
    active: () => (agents.phase(issue) === "fixing" ? agents.runId(issue) : undefined),
    embed: (id, screen) => embedAgent(pi, id, screen),
    onChange: agents.onChange,
  };
};

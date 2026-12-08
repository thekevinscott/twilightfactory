import { readFile } from "node:fs/promises";
import path from "node:path";
import * as gh from "twilight-gh";
import type { AgentKind } from "./agent-requests.js";
import { agentWorktree, issueBranch } from "./agent-worktree.js";
import { failedJobsSection } from "./failed-jobs.js";
import type { GitHub } from "./implementors/action.js";
import { ISSUE_STATE_FILE } from "./implementors/issue.js";
import { PULL_REQUEST_STATE_FILE } from "./implementors/pull-request.js";
import { issueAgentPrompt } from "./issue-machines.js";
import { pullRequestAgentPrompt } from "./pull-request-agent.js";
import { scheduledAgentPrompt } from "./scheduled-agents.js";

// A run-ci PR's own failed tests run (#893), with its failed jobs.
const failedRunText = async (github: GitHub, repo: string, run: gh.Run) =>
  [`${gh.WORKFLOW} run ${run.id} failed at ${run.headSha}: ${run.url}`, `Conclusion: ${run.conclusion}`, ...(await failedJobsSection(github, repo, run.id))].join("\n\n");

const pullRequestPrompt = async (github: GitHub, repo: string, number: number) => {
  const { failedRun, beyondMain, comments, ...pr } = await gh.pullRequestThread(github, repo, number);
  const failed = failedRun ? await failedRunText(github, repo, failedRun) : undefined;
  return { head: pr.head, prompt: pullRequestAgentPrompt(pr, comments, failed, beyondMain) };
};

// The reason tf's last push of the agent's commits was refused, which DELIVER keeps in the state file (#1271).
const refusedSection = async (cwd: string, branch: string, stateFile: string) => {
  const file = path.join(await agentWorktree(cwd, branch), stateFile);
  const refused = await readFile(file, "utf8").then(text => (JSON.parse(text) as { refused?: string }).refused, () => undefined);
  return refused ? ["", "", "tf's push of your commits was refused. Fix your commits so it goes through; don't rewrite any already on origin:", "", refused].join("\n") : "";
};

// The task of the subagent a start request asks for (agent-requests.ts). With `cwd`, the checkout, it also carries why
// tf's last push was refused. A scheduled agent's comes from its folder in agents/, read from the checkout tf runs in.
export const agentPrompt = async (github: GitHub, repo: string, kind: AgentKind | "agent", target: number | string, cwd?: string) => {
  if (kind === "agent") { return scheduledAgentPrompt(process.cwd(), String(target)); }
  const number = Number(target);
  const { prompt, head } = kind === "issue"
    ? { prompt: await issueAgentPrompt(github, repo, number), head: issueBranch(number) }
    : await pullRequestPrompt(github, repo, number);
  if (cwd === undefined) { return prompt; }
  return prompt + (await refusedSection(cwd, head, kind === "issue" ? ISSUE_STATE_FILE : PULL_REQUEST_STATE_FILE));
};

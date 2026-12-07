import * as gh from "twilight-gh";
import type { AgentKind } from "./agent-requests.js";
import { failedJobsSection } from "./failed-jobs.js";
import type { GitHub } from "./implementors/action.js";
import { issueAgentPrompt } from "./issue-machines.js";
import { pullRequestAgentPrompt } from "./pull-request-agent.js";
import { scheduledAgentPrompt } from "./scheduled-agents.js";
import { comments } from "./pull-request-tick.js";

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

// A run-ci PR is judged by its own tests run (#893); only a failure or a job timeout counts, as on main.
const failedOwnRun = async (github: GitHub, repo: string, headSha: string) => {
  const { data } = await github.rest.actions.listWorkflowRuns({ ...split(repo), workflow_id: gh.WORKFLOW, head_sha: headSha, per_page: 1 });
  const [run] = data.workflow_runs;
  if (run?.status !== "completed" || (run.conclusion !== "failure" && run.conclusion !== "timed_out")) { return; }
  return [`${gh.WORKFLOW} run ${run.id} failed at ${headSha}: ${run.html_url}`, `Conclusion: ${run.conclusion}`, ...(await failedJobsSection(github, repo, run.id))].join("\n\n");
};

const pullRequestPrompt = async (github: GitHub, repo: string, number: number) => {
  const [{ data }, all] = await Promise.all([github.rest.pulls.get({ ...split(repo), pull_number: number }), comments(github, repo, number)]);
  const runCi = (data.labels ?? []).some(({ name }) => name === gh.RUN_CI_LABEL);
  const failedRun = runCi ? await failedOwnRun(github, repo, data.head.sha) : undefined;
  return pullRequestAgentPrompt({ number, url: data.html_url, head: data.head.ref, base: data.base.ref }, all, failedRun);
};

// The task of the subagent a start request asks for (agent-requests.ts).
// A scheduled agent's comes from its folder in agents/, read from the checkout tf runs in.
export const agentPrompt = (github: GitHub, repo: string, kind: AgentKind | "agent", target: number | string) => {
  if (kind === "agent") { return scheduledAgentPrompt(process.cwd(), String(target)); }
  return kind === "issue" ? issueAgentPrompt(github, repo, Number(target)) : pullRequestPrompt(github, repo, Number(target));
};

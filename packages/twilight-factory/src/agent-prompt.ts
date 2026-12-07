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
  return { head: data.head.ref, prompt: pullRequestAgentPrompt({ number, url: data.html_url, head: data.head.ref, base: data.base.ref }, all, failedRun) };
};

// The reason tf's last push of the agent's commits was refused, which DELIVER keeps in the state file (#1271).
const refusedSection = async (cwd: string, branch: string, stateFile: string) => {
  const file = path.join(await agentWorktree(cwd, branch), stateFile);
  const refused = await readFile(file, "utf8").then(text => (JSON.parse(text) as { refused?: string }).refused, () => undefined);
  return refused ? ["", "", "tf's push of your commits was refused. Fix your commits so it goes through; don't rewrite any already on origin:", "", refused].join("\n") : "";
};

// The task of the subagent a start request asks for (agent-requests.ts). A scheduled agent's comes from its folder in
// agents/, read from the checkout tf runs in. With `cwd`, the checkout, an issue or pull request agent's also carries
// why tf's last push was refused.
export const agentPrompt = async (github: GitHub, repo: string, kind: AgentKind | "agent", target: number | string, cwd?: string) => {
  if (kind === "agent") { return scheduledAgentPrompt(process.cwd(), String(target)); }
  const number = Number(target);
  const { prompt, head } = kind === "issue"
    ? { prompt: await issueAgentPrompt(github, repo, number), head: issueBranch(number) }
    : await pullRequestPrompt(github, repo, number);
  if (cwd === undefined) { return prompt; }
  return prompt + (await refusedSection(cwd, head, kind === "issue" ? ISSUE_STATE_FILE : PULL_REQUEST_STATE_FILE));
};

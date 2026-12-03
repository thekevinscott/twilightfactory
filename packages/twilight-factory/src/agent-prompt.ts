import type { AgentKind } from "./agent-requests.js";
import type { GitHub } from "./implementors/action.js";
import { issueAgentPrompt } from "./issue-machines.js";
import { pullRequestAgentPrompt } from "./pull-request-agent.js";
import { comments } from "./pull-request-tick.js";

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

const pullRequestPrompt = async (github: GitHub, repo: string, number: number) => {
  const [{ data }, all] = await Promise.all([github.rest.pulls.get({ ...split(repo), pull_number: number }), comments(github, repo, number)]);
  return pullRequestAgentPrompt({ number, url: data.html_url, head: data.head.ref, base: data.base.ref }, all);
};

// The task of the subagent a start request asks for (agent-requests.ts).
export const agentPrompt = (github: GitHub, repo: string, kind: AgentKind, number: number) =>
  kind === "issue" ? issueAgentPrompt(github, repo, number) : pullRequestPrompt(github, repo, number);

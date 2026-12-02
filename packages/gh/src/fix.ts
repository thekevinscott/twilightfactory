// Whether main's head is the latest fix's code and that fix's own tests.yml run passed, so main needs no run of its own (#498).
import type { Octokit } from "@octokit/rest";
import { RUN_CI_LABEL, WORKFLOW } from "./index.js";

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

const treeOf = async (github: Octokit, repo: string, sha: string) =>
  (await github.rest.git.getCommit({ ...split(repo), commit_sha: sha })).data.tree.sha;

// The latest fix is the most recently merged pull request labeled run-ci. Its merge commit has its branch's tree when
// the branch was up to date with main, so the branch's own full run tested main's code.
export const fixPassed = async (github: Octokit, repo: string, head: string): Promise<boolean> => {
  const { data } = await github.rest.pulls.list({ ...split(repo), state: "closed", sort: "updated", direction: "desc", per_page: 100 });
  const [fix] = data
    .filter(pull => pull.merged_at && pull.labels.some(label => label.name === RUN_CI_LABEL))
    .sort((a, b) => (b.merged_at ?? "").localeCompare(a.merged_at ?? ""));
  if (!fix || (await treeOf(github, repo, fix.head.sha)) !== (await treeOf(github, repo, head))) { return false; }
  const runs = await github.rest.actions.listWorkflowRuns({ ...split(repo), workflow_id: WORKFLOW, head_sha: fix.head.sha, per_page: 1 });
  const [run] = runs.data.workflow_runs;
  return run?.status === "completed" && run.conclusion === "success";
};

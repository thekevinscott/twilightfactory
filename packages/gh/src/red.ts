// A red main: its issues, and whether its failure is a flake.
import type { Octokit } from "@octokit/rest";
import { RED_LABEL, type Run, runKind, WORKFLOW } from "./index.js";

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

const commitOf = async (github: Octokit, repo: string, sha: string) =>
  (await github.rest.git.getCommit({ ...split(repo), commit_sha: sha })).data;

// The commits whose code is the red run's: its own, and each parent with the same tree. A merge commit's tree equals
// its branch head's when the branch was up to date with main, so the branch's own run tested the same code.
const sameCode = async (github: Octokit, repo: string, sha: string): Promise<string[]> => {
  const commit = await commitOf(github, repo, sha);
  const shas = [sha];
  for (const parent of commit.parents) {
    if ((await commitOf(github, repo, parent.sha)).tree.sha === commit.tree.sha) { shas.push(parent.sha); }
  }
  return shas;
};

// A full tests.yml run of the same kind that passed on the red run's code, on any branch. pr-tests.yml runs only
// the specs a diff touches, so its pass says nothing about the spec that failed.
export const passedElsewhere = async (github: Octokit, repo: string, red: Run): Promise<Run | null> => {
  const shas = await sameCode(github, repo, red.headSha);
  for (const sha of shas) {
    const { data } = await github.rest.actions.listWorkflowRuns({ ...split(repo), workflow_id: WORKFLOW, head_sha: sha, status: "success", per_page: 100 });
    const passed = data.workflow_runs.find(
      run => run.id !== red.id && run.conclusion === "success" && runKind({ displayTitle: run.display_title }) === runKind(red),
    );
    if (passed) {
      return {
        id: passed.id,
        status: passed.status ?? "",
        conclusion: passed.conclusion ?? "",
        createdAt: passed.created_at,
        headSha: passed.head_sha,
        displayTitle: passed.display_title,
        url: passed.html_url,
      };
    }
  }
  return null;
};

export const openRedIssues = async (github: Octokit, repo: string): Promise<number[]> => {
  const { data } = await github.rest.issues.listForRepo({ ...split(repo), labels: RED_LABEL, state: "open", per_page: 100 });
  return data.filter(issue => !issue.pull_request).map(issue => issue.number);
};

export const openRedIssue = async (github: Octokit, repo: string): Promise<boolean> =>
  (await openRedIssues(github, repo)).length > 0;

export const fileIssue = async (github: Octokit, repo: string, run: Run): Promise<void> => {
  await github.rest.issues.create({
    ...split(repo),
    labels: [RED_LABEL],
    title: `main is red at ${run.headSha.slice(0, 7)}`,
    body: `${run.displayTitle} failed: ${run.url}`,
  });
};

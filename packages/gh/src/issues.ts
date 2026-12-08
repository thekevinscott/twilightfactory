import type { Octokit } from "@octokit/rest";

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

export const closeIssue = async (github: Octokit, repo: string, number: number): Promise<void> => {
  await github.rest.issues.update({ ...split(repo), issue_number: number, state: "closed", state_reason: "completed" });
};

export const closeDuplicateIssue = async (github: Octokit, repo: string, number: number, of: number): Promise<void> => {
  await github.rest.issues.createComment({ ...split(repo), issue_number: number, body: `Duplicate of #${of}` });
  await github.rest.issues.update({ ...split(repo), issue_number: number, state: "closed", state_reason: "not_planned" });
};

// Resolves to every label the issue has after the add.
export const addLabel = async (github: Octokit, repo: string, number: number, label: string): Promise<string[]> =>
  (await github.rest.issues.addLabels({ ...split(repo), issue_number: number, labels: [label] })).data.map(({ name }) => name);

export const closeUnplanned = async (github: Octokit, repo: string, number: number): Promise<void> => {
  await github.rest.issues.update({ ...split(repo), issue_number: number, state: "closed", state_reason: "not_planned" });
};

// GitHub answers 404 for a label the issue doesn't have, which is already the state asked for.
export const removeLabel = async (github: Octokit, repo: string, number: number, label: string): Promise<void> => {
  await github.rest.issues.removeLabel({ ...split(repo), issue_number: number, name: label }).catch((error: { status?: number }) => {
    if (error.status !== 404) { throw error; }
  });
};

// GitHub links issues by their database id, not their number.
export const issueId = async (github: Octokit, repo: string, number: number): Promise<number> =>
  (await github.rest.issues.get({ ...split(repo), issue_number: number })).data.id;

// GitHub refuses a link that already exists with a 422, which is already the state asked for (#1571).
export const addBlockedBy = async (github: Octokit, repo: string, number: number, blockerId: number): Promise<void> => {
  await github.request("POST /repos/{owner}/{repo}/issues/{issue_number}/dependencies/blocked_by", { ...split(repo), issue_number: number, issue_id: blockerId })
    .catch((error: { status?: number; message?: string }) => {
      if (error.status !== 422 || !error.message?.includes("already been taken")) { throw error; }
    });
};

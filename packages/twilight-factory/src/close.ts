import { signedIn } from "./state.js";

// Closes the pull requests first: a failure leaves the issue open, where Kevin can press x again (#1057).
export const closeIssue = async (cwd: string, number: number, pullRequests: number[]) => {
  const { github, repo } = await signedIn(cwd);
  const [owner = "", name = ""] = repo.split("/");
  for (const pr of pullRequests) {
    await github.rest.pulls.update({ owner, repo: name, pull_number: pr, state: "closed" });
  }
  await github.rest.issues.update({ owner, repo: name, issue_number: number, state: "closed", state_reason: "not_planned" });
};

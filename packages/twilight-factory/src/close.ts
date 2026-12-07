import * as gh from "twilight-gh";
import { signedIn } from "./state.js";

// Closes the pull requests first: a failure leaves the issue open, where Kevin can press x again (#1057).
export const closeIssue = async (cwd: string, number: number, pullRequests: number[]) => {
  const { github, repo } = await signedIn(cwd);
  for (const pr of pullRequests) {
    await gh.closePullRequest(github, repo, pr);
  }
  await gh.closeUnplanned(github, repo, number);
};

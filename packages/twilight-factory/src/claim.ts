import { signedIn } from "./state.js";

// tf restarts a finished agent only on a change to its issue, and a comment is one; the label alone is not (#1164).
const RECLAIM = "Claimed again: tf starts a new agent on this issue.";

export const claimIssue = async (cwd: string, number: number, connect = signedIn) => {
  try {
    const { github, repo } = await connect(cwd);
    const [owner = "", name = ""] = repo.split("/");
    const { data: labels } = await github.rest.issues.addLabels({ owner, repo: name, issue_number: number, labels: ["claim"] });
    if (labels.some(label => label.name === "complete")) {
      await github.rest.issues.createComment({ owner, repo: name, issue_number: number, body: RECLAIM });
    }
  } catch (error) {
    process.stderr.write(`tf: couldn't claim #${number}: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
};

import * as gh from "twilight-gh";
import { signedIn } from "./state.js";

// tf restarts a finished agent only on a change to its issue, and a comment is one; the label alone is not (#1164).
// `started`: the pane already started the agent, and a comment would restart it once it ends (#1250).
const RECLAIM = "Claimed again: tf starts a new agent on this issue.";

export const claimIssue = async (cwd: string, number: number, connect = signedIn, started = false) => {
  try {
    const { github, repo } = await connect(cwd);
    const labels = await gh.addLabel(github, repo, number, "claim");
    if (!labels.includes("complete")) { return; }
    if (started) {
      await gh.removeLabel(github, repo, number, "complete");
    } else {
      await gh.commentOnIssue(github, repo, number, RECLAIM);
    }
  } catch (error) {
    process.stderr.write(`tf: couldn't claim #${number}: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
};

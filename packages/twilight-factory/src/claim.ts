import { readFile } from "node:fs/promises";
import path from "node:path";
import type { AgentStateFile } from "twilight-agent-machine";
import * as gh from "twilight-gh";
import { agentWorktree, issueBranch } from "./agent-worktree.js";
import { ISSUE_STATE_FILE } from "./implementors/issue.js";
import { signedIn } from "./state.js";

// tf restarts a finished agent only on a change to its issue, and a comment is one; the label alone is not (#1164).
// `started`: the pane already started the agent, and a comment would restart it once it ends (#1250).
const RECLAIM = "Claimed again: tf starts a new agent on this issue.";

const finished = async (cwd: string, number: number) => {
  const file = path.join(await agentWorktree(cwd, issueBranch(number)), ISSUE_STATE_FILE);
  const state = await readFile(file, "utf8").then(text => JSON.parse(text) as AgentStateFile, () => undefined);
  return state?.finished === true;
};

export const claimIssue = async (cwd: string, number: number, connect = signedIn, started = false) => {
  try {
    const { github, repo } = await connect(cwd);
    await gh.addLabel(github, repo, number, "claim");
    if (started || !(await finished(cwd, number).catch(() => false))) { return; }
    await gh.commentOnIssue(github, repo, number, RECLAIM);
  } catch (error) {
    process.stderr.write(`tf: couldn't claim #${number}: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
};

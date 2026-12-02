import * as gh from "twilight-gh";
import { githubRepo } from "./github-repo.js";
import { nextAgent } from "./issue-agent.js";
import { githubToken } from "./token.js";

// What tf does about the issue's agent once it stopped, for a host that runs the agents itself: it counts a new
// agent on the issue, or hands the issue to Kevin after MAX_RESUMES.
export const followUp = async (cwd: string, issue: number) => {
  const token = await githubToken(({ userCode, verificationUri }) => {
    process.stderr.write(`sign in to GitHub: enter ${userCode} at ${verificationUri}\n`);
  });
  return nextAgent(cwd, gh.client(token), await githubRepo(cwd), issue);
};

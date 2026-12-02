import * as gh from "twilight-gh";
import { loadConfig } from "./config.js";
import { readState } from "./current-state.js";
import { githubRepo } from "./github-repo.js";
import { githubToken } from "./token.js";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// What tf derives on a refresh, read once and changed by nothing: for a screen that isn't tf's own.
export const snapshot = async (cwd: string) => {
  const token = await githubToken(({ userCode, verificationUri }) => {
    process.stderr.write(`sign in to GitHub: enter ${userCode} at ${verificationUri}\n`);
  });
  const github = gh.client(token);
  const repo = await githubRepo(cwd);
  const [main, issues] = await Promise.all([
    loadConfig(cwd).then(config => readState(github, repo, config)),
    gh.paneIssues(github, repo).catch((error: unknown) => ({ error: message(error) })),
  ]);
  return "error" in issues ? { repo, main, issues: [], issuesError: issues.error } : { repo, main, issues };
};

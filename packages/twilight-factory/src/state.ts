import * as gh from "twilight-gh";
import { loadConfig } from "./config.js";
import { readState } from "./current-state.js";
import { githubRepo } from "./github-repo.js";
import { githubToken } from "./token.js";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const signedIn = async (cwd: string) => {
  const token = await githubToken(({ userCode, verificationUri }) => {
    process.stderr.write(`sign in to GitHub: enter ${userCode} at ${verificationUri}\n`);
  });
  return { github: gh.client(token), repo: await githubRepo(cwd) };
};

// What tf derives on a refresh, read once and changed by nothing: for a screen that isn't tf's own.
export const snapshot = async (cwd: string) => {
  const { github, repo } = await signedIn(cwd);
  const [main, issues] = await Promise.all([
    loadConfig(cwd).then(config => readState(github, repo, config)),
    gh.paneIssues(github, repo).catch((error: unknown) => ({ error: message(error) })),
  ]);
  return "error" in issues ? { repo, main, issues: [], issuesError: issues.error } : { repo, main, issues };
};

// One issue with its body and comments, for a screen that isn't tf's own to drill into.
export const issue = async (cwd: string, number: number) => {
  const { github, repo } = await signedIn(cwd);
  return gh.issueDetail(github, repo, number);
};

export const section = (title: string, lines: string[]) => (lines.length > 0 ? [`${title}:`, ...lines.map(line => `  ${line}`)] : [`${title}: none`]);

// Everything at once for a status question, as lines for a chat to read.
export const report = async (cwd: string) => {
  const { github, repo } = await signedIn(cwd);
  const [main, issues, pullRequests, runs] = await Promise.all([
    loadConfig(cwd).then(config => readState(github, repo, config)),
    gh.openIssues(github, repo),
    gh.pullRequestSummaries(github, repo),
    gh.recentRuns(github, repo),
  ]);
  const running = main.running ? ` (${main.running} run in progress)` : "";
  const fixing = main.fixing && main.fixing.length > 0 ? ` (fixing #${main.fixing.join(" #")})` : "";
  return [
    `State: ${main.state}${running}${fixing}`,
    ...section("Open issues", issues.map(gh.issueLine)),
    ...section("Pull requests", pullRequests.map(gh.pullRequestLine)),
    ...section(`${gh.WORKFLOW} runs on main`, runs.map(gh.runLine)),
  ];
};

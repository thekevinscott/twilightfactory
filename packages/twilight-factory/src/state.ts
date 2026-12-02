import * as gh from "twilight-gh";
import { agentIssues, alive } from "./agent-worktree.js";
import { loadConfig } from "./config.js";
import { readState } from "./current-state.js";
import { githubRepo } from "./github-repo.js";
import { type IssueMarks, noMarks, stateIcon } from "./issue-rows.js";
import { fixerStep } from "./red-fixer.js";
import { pausedLine } from "./rate-limit.js";
import { githubToken } from "./token.js";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const signedIn = async (cwd: string) => {
  const token = await githubToken(({ userCode, verificationUri }) => {
    process.stderr.write(`sign in to GitHub: enter ${userCode} at ${verificationUri}\n`);
  });
  return { github: gh.client(token), repo: await githubRepo(cwd) };
};

type GitHub = ReturnType<typeof gh.client>;

// The marks tf's own pane gets from its loop, read from GitHub and the agents' worktrees. Only tf's process knows
// which agents are asking Kevin, so a draft awaiting approval is the one question shown here.
const issueMarks = async (github: GitHub, repo: string, cwd: string): Promise<IssueMarks> => {
  const marks = noMarks();
  const [merge, agents] = await Promise.all([
    gh.openMergeability(github, repo).catch((): gh.Mergeability => ({ conflicted: [], unknown: [], open: [], drafts: [] })),
    agentIssues(cwd).catch(() => []),
  ]);
  const conflicting = merge.conflicted.map(pr => pr.number);
  const details = await gh.pullRequestDetails(github, repo, [...new Set([...merge.open, ...merge.drafts])]).catch(() => []);
  for (const pr of details) {
    for (const issue of pr.closes) {
      marks.inReview.add(issue);
      if (conflicting.includes(pr.number)) { marks.conflicted.add(issue); }
      if (merge.drafts.includes(pr.number) && pr.body.trimStart().startsWith(gh.NEEDS_APPROVAL)) { marks.awaiting.add(issue); }
    }
  }
  for (const { issue, dir } of agents) {
    if (await alive(dir)) { marks.working.add(issue); }
  }
  return marks;
};

// What tf derives on a refresh, read once and changed by nothing: for a screen that isn't tf's own.
// A rate limit shows as tf's own pause line in place of main's state.
export const snapshot = async (cwd: string) => {
  const { github, repo } = await signedIn(cwd);
  const config = await loadConfig(cwd);
  const { warning } = config;
  try {
    const [main, issues, marks] = await Promise.all([
      readState(github, repo, config),
      gh.paneIssues(github, repo).catch((error: unknown) => ({ error: message(error) })),
      issueMarks(github, repo, cwd),
    ]);
    if ("error" in issues) { return { repo, main, warning, issues: [], issuesError: issues.error }; }
    return { repo, main, warning, issues: issues.map(row => Object.assign(row, { icon: stateIcon(row, marks) })) };
  } catch (error) {
    if (gh.isRateLimit(error)) { return { repo, warning, issues: [], error: pausedLine(error) }; }
    throw error;
  }
};

// One issue with its body and comments, for a screen that isn't tf's own to drill into.
export const issue = async (cwd: string, number: number) => {
  const { github, repo } = await signedIn(cwd);
  return gh.issueDetail(github, repo, number);
};

// The red fixer's step for a host that starts its own agents; `working` says whether its fixer is at work.
export const fixer = async (cwd: string, working: boolean) => {
  const { github, repo } = await signedIn(cwd);
  const state = await loadConfig(cwd).then(config => readState(github, repo, config));
  return fixerStep(cwd, github, repo, state, working);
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

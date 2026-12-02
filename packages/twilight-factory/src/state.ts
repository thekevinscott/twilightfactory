import * as gh from "twilight-gh";
import { agentIssues, alive } from "./agent-worktree.js";
import { claudeCodeResolverTask } from "./conflict-resolver.js";
import { claimConflicts } from "./conflicts.js";
import { type Config, loadConfig } from "./config.js";
import { readState } from "./current-state.js";
import { githubRepo } from "./github-repo.js";
import { claimSpecEdits } from "./pull-request-events.js";
import { specReviewPrompt } from "./spec-reviewer.js";
import { type IssueMarks, noMarks, stateIcon } from "./issue-rows.js";
import { fixerStep } from "./red-fixer.js";
import { pausedLine } from "./rate-limit.js";
import { isDue, releaseTag } from "./release.js";
import { isFull, reviewBar, reviewSize, unreviewedLines } from "./review-bar.js";
import { lastReviewedCommit } from "./reviews.js";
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

const review = async (cwd: string, config: Config) => {
  try {
    const size = reviewSize(config);
    const lines = await unreviewedLines(cwd);
    return { text: reviewBar(lines, size), full: isFull(lines, size), from: await lastReviewedCommit(cwd) };
  } catch (error) {
    return { text: `review: ${message(error).split("\n")[0]}`, full: true };
  }
};

// The release button's question names what a release would cut; a failed check leaves it quiet, as tf's own pane does.
const release = async (github: GitHub, repo: string) => {
  const candidate = await gh.releaseCandidate(github, repo).catch(() => null);
  if (!isDue(candidate)) { return { due: false }; }
  const since = candidate.since === null ? "first release" : `${candidate.since.commits} commits since ${candidate.since.tag}`;
  return { due: true, sha: candidate.sha, tag: releaseTag(candidate.sha), since };
};

// Auto mode (#306) for a screen that starts the agents itself: the ready issues that have no agent worktree yet.
const autoStarts = async (github: GitHub, repo: string, cwd: string, { auto, skip_labels, max_running }: Config["agents"]) => {
  if (!auto) { return; }
  const [queue, agents] = await Promise.all([gh.autoQueue(github, repo, skip_labels), agentIssues(cwd).catch(() => [])]);
  const started = new Set(agents.map(agent => agent.issue));
  return { ready: queue.ready.filter(number => !started.has(number)), maxRunning: max_running };
};

// What tf derives on a refresh, read once and changed by nothing: for a screen that isn't tf's own.
// A rate limit shows as tf's own pause line in place of main's state.
export const snapshot = async (cwd: string) => {
  const { github, repo } = await signedIn(cwd);
  const config = await loadConfig(cwd);
  const { warning } = config;
  try {
    const [main, issues, marks, bar, due, auto] = await Promise.all([
      readState(github, repo, config),
      gh.paneIssues(github, repo).catch((error: unknown) => ({ error: message(error) })),
      issueMarks(github, repo, cwd),
      review(cwd, config),
      release(github, repo),
      autoStarts(github, repo, cwd, config.agents).catch(() => undefined),
    ]);
    const shared = { repo, main, warning, review: bar, release: due, auto };
    if ("error" in issues) { return { ...shared, issues: [], issuesError: issues.error }; }
    return { ...shared, issues: issues.map(listed => Object.assign(listed, { icon: stateIcon(listed, marks) })) };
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

// The release the button offers, cut only while it is still the one offered: main may have moved since.
export const cutRelease = async (cwd: string, sha: string) => {
  const { github, repo } = await signedIn(cwd);
  const candidate = await gh.releaseCandidate(github, repo);
  if (!isDue(candidate) || candidate.sha !== sha) { throw new Error(`no release due at ${sha.slice(0, 7)}`); }
  const tag = releaseTag(sha);
  return `released ${tag} ${await gh.createRelease(github, repo, tag, sha)}`;
};

// The spec reviews no one has started yet, each claimed with a comment on its pull request, for a screen that
// starts its own agents.
export const specReviews = async (cwd: string) => {
  const { github, repo } = await signedIn(cwd);
  return (await claimSpecEdits(github, repo)).map(edit => ({ number: edit.number, prompt: specReviewPrompt(edit) }));
};

// The conflict resolvers a screen that isn't tf's own is to start, each head marked on GitHub as tf marks it.
export const conflicts = async (cwd: string) => {
  const { github, repo } = await signedIn(cwd);
  return (await claimConflicts(github, repo)).map(pr => ({ number: pr.number, task: claudeCodeResolverTask(pr) }));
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

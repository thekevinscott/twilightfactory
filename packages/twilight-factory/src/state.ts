import * as gh from "twilight-gh";
import { askedKevin } from "./agent-owner.js";
import { agentIssues, alive } from "./agent-worktree.js";
import { claudeCodeResolverTask } from "./conflict-resolver.js";
import { claimConflicts } from "./conflicts.js";
import { type Config, loadConfig } from "./config.js";
import { type MainState, readState } from "./current-state.js";
import { githubRepo } from "./github-repo.js";
import { claimSpecEdits } from "./pull-request-events.js";
import { specReviewPrompt } from "./spec-reviewer.js";
import { type IssueMarks, noMarks, stateIcon } from "./issue-rows.js";
import { fixerStep } from "./red-fixer.js";
import { pausedLine } from "./rate-limit.js";
import { isDue, releaseTag } from "./release.js";
import { isFull, reviewSize, shortReviewBar, unreviewedLines } from "./review-bar.js";
import { lastReviewedCommit } from "./reviews.js";
import { appConfigFile, githubToken } from "./token.js";
import { behindOrigin } from "./worktrees.js";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const signIn = () =>
  githubToken(({ userCode, verificationUri }) => {
    process.stderr.write(`sign in to GitHub: enter ${userCode} at ${verificationUri}\n`);
  });

export const signedIn = async (cwd: string) => ({ github: gh.client(await signIn(), {}, { paced: false }), repo: await githubRepo(cwd) });

type GitHub = ReturnType<typeof gh.client>;

const asked = (github: GitHub, repo: string, number: number) => gh.issueComments(github, repo, number).then(askedKevin, () => false);

// The marks tf's own pane gets from its loop, read from GitHub and the agents' worktrees. tf asks Kevin in a comment,
// on a stopped agent's issue or on the red issue its fixer gave up on, so those read the same as in tf (#580).
// Also each issue's open pull requests, for its note.
const issueMarks = async (github: GitHub, repo: string, cwd: string, red: Promise<number[]>) => {
  const marks: IssueMarks = noMarks();
  const closers = new Map<number, number[]>();
  const [merge, agents] = await Promise.all([
    gh.openMergeability(github, repo).catch((): gh.Mergeability => ({ conflicted: [], unknown: [], open: [], drafts: [] })),
    agentIssues(cwd).catch(() => []),
  ]);
  const conflicting = merge.conflicted.map(pr => pr.number);
  const details = await gh.pullRequestDetails(github, repo, [...new Set([...merge.open, ...merge.drafts])]).catch(() => []);
  for (const pr of details) {
    for (const issue of pr.closes) {
      marks.inReview.add(issue);
      closers.set(issue, [...(closers.get(issue) ?? []), pr.number]);
      if (conflicting.includes(pr.number)) { marks.conflicted.add(issue); }
      if (merge.drafts.includes(pr.number) && pr.body.trimStart().startsWith(gh.NEEDS_APPROVAL)) { marks.awaiting.add(issue); }
    }
  }
  await Promise.all(agents.map(async ({ issue: number, dir }) => {
    if (await alive(dir)) { marks.working.add(number); }
    else if (await asked(github, repo, number)) { marks.asking.add(number); }
  }));
  await Promise.all((await red).map(async number => {
    if (await asked(github, repo, number)) { marks.phases.set(number, "question"); }
  }));
  return { marks, closers };
};

// The fixer's phase as tf's status row reads it once tf asked Kevin on a red issue (#612).
const withFixerPhase = async (github: GitHub, repo: string, main: MainState) => {
  const gaveUp = await Promise.all((main.fixing ?? []).map(number => asked(github, repo, number)));
  return gaveUp.includes(true) ? { ...main, phase: "question" as const } : main;
};

// tf's pane notes what its loop did as it happens and keeps that in memory. A screen that isn't tf's own reads the
// same from tf's newest marked comment on the issue or on an open pull request that closes it.
const latestNote = (notes: gh.TfNote[], shown: number, closers: number[]) =>
  notes
    .filter(({ number }) => number === shown || closers.includes(number))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .map(({ number, text }) => (number === shown ? text : `#${number} ${text}`))
    .at(0);

const review = async (cwd: string, config: Config) => {
  try {
    const size = reviewSize(config);
    const lines = await unreviewedLines(cwd);
    return { ...shortReviewBar(lines, size), full: isFull(lines, size), from: await lastReviewedCommit(cwd) };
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

// Auto mode (#306) for a screen that starts the agents itself: the ready issues with no agent worktree and no open
// pull request closing them, since an agent started by hand or from another checkout leaves only the latter (#639).
const autoStarts = async (github: GitHub, repo: string, cwd: string, { auto, skip_labels, max_running }: Config["agents"], inReview: Promise<Set<number>>) => {
  if (!auto) { return; }
  const [queue, agents, reviewed] = await Promise.all([gh.autoQueue(github, repo, skip_labels), agentIssues(cwd).catch(() => []), inReview]);
  const started = new Set([...agents.map(agent => agent.issue), ...reviewed]);
  return { ready: queue.ready.filter(number => !started.has(number)), maxRunning: max_running };
};

// What tf derives on a refresh, read once and changed by nothing: for a screen that isn't tf's own.
// A rate limit shows as tf's own pause line in place of main's state.
export const snapshot = async (cwd: string) => {
  const { github, repo } = await signedIn(cwd);
  const config = await loadConfig(cwd);
  const { warning } = config;
  try {
    const main = readState(github, repo, config).then(({ run: _run, ...read }) => withFixerPhase(github, repo, read));
    const marked = issueMarks(github, repo, cwd, main.then(({ fixing }) => fixing ?? [], () => []));
    const [state, issues, { marks, closers }, bar, due, auto, notes, behind] = await Promise.all([
      main,
      gh.paneIssues(github, repo).catch((error: unknown) => ({ error: message(error) })),
      marked,
      review(cwd, config),
      release(github, repo),
      autoStarts(github, repo, cwd, config.agents, marked.then(({ marks: { inReview } }) => inReview)).catch(() => undefined),
      gh.tfNotes(github, repo).catch(() => []),
      behindOrigin(cwd),
    ]);
    const shared = { repo, main: state, warning, behind, review: bar, release: due, auto, autoMode: config.agents.auto };
    if ("error" in issues) { return { ...shared, issues: [], issuesError: issues.error }; }
    const note = (shown: number) => latestNote(notes, shown, closers.get(shown) ?? []);
    return { ...shared, issues: issues.map(listed => Object.assign(listed, { icon: stateIcon(listed, marks), note: note(listed.number) })) };
  } catch (error) {
    if (gh.isRateLimit(error)) { return { repo, warning, issues: [], error: pausedLine(error) }; }
    throw error;
  }
};

// Dispatched like tf's own runs, so the state machine sees an ordinary run.
export const dispatch = async (cwd: string, kind: gh.Kind) => {
  const token = await signIn();
  const app = await gh.readAppConfig(appConfigFile());
  await gh.startRun(gh.dispatchClient(token, app), await githubRepo(cwd), kind);
};

// One issue with its body, its comments and the drafts it waits on Kevin to approve, for a screen that isn't tf's own to drill into.
export const issue = async (cwd: string, number: number) => {
  const { github, repo } = await signedIn(cwd);
  const [detail, approvals] = await Promise.all([
    gh.issueDetail(github, repo, number),
    gh.approvalPullRequests(github, repo, number).catch(() => []),
  ]);
  return { ...detail, approvals };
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

import * as gh from "twilight-gh";
import { fromLoop } from "./active-session.js";
import { askedKevin } from "./agent-owner.js";
import { processAlive } from "./agent-requests.js";
import { type AgentRow, agentTable } from "./agent-table.js";
import { agentIssues, branchIssue, commitsAhead } from "./agent-worktree.js";
import { type Config, loadConfig } from "./config.js";
import { type MainState, readState } from "./current-state.js";
import { mainLabel, warnings } from "./main-label.js";
import { githubRepo } from "./github-repo.js";
import { type FixCi, type IssueMarks, issueState, noMarks, stateIcon } from "./issue-marks.js";
import { pausedLine } from "./rate-limit.js";
import { isDue, releaseTag } from "./release.js";
import { isFull, reviewSize, shortReviewBar, unreviewedLines } from "./review-bar.js";
import { lastReviewedCommit } from "./reviews.js";
import { appConfigFile, githubToken } from "./token.js";
import { behindOrigin } from "./worktrees.js";
import { type IssueStatus, listedIssue, paneIssues, type TfNote, tfNotes } from "./pane-issues.js";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const signIn = () =>
  githubToken(({ userCode, verificationUri }) => {
    process.stderr.write(`sign in to GitHub: enter ${userCode} at ${verificationUri}\n`);
  });

// The mod gives up on a read after 30s, so a stalled answer gets 8s before it is asked again (#836), and all of a
// command's requests together get 20s, leaving the rest for startup, sign-in and git (#838).
const STALL_MS = 8000;
const BUDGET_MS = 20_000;

export const signedIn = async (cwd: string) => ({
  github: gh.client(await signIn(), {}, { paced: false, timeout: STALL_MS, budget: BUDGET_MS }),
  repo: await githubRepo(cwd),
});

type GitHub = ReturnType<typeof gh.client>;

// Only tf's loop reads the state, with its own client (#1158, #1159).
export interface SignedIn { github: GitHub; repo: string }

const fixCi = (run: gh.Run | null): FixCi | undefined => {
  if (!run) { return undefined; }
  if (run.status !== "completed") { return "running"; }
  if (run.conclusion === "success") { return "passed"; }
  return run.conclusion === "failure" || run.conclusion === "timed_out" ? "failed" : undefined;
};

// A run-ci pull request is judged by its own tests.yml run, so its issue's icon follows that run (#891).
const fixRuns = (github: GitHub, repo: string, marks: IssueMarks, details: gh.PullRequestDetail[]) =>
  Promise.all(details.filter(({ labels, headSha }) => labels.includes(gh.RUN_CI_LABEL) && headSha !== "").map(async ({ headSha, closes }) => {
    const ci = fixCi(await gh.headRun(github, repo, headSha).catch(() => null));
    if (ci) { for (const issue of closes) { marks.ci.set(issue, ci); } }
  }));

export interface Refusal { kind: string; text: string }

const parseRefusal = (json: string | null): Refusal | undefined => {
  try {
    return json ? (JSON.parse(json) as Refusal) : undefined;
  } catch {
    return undefined;
  }
};

// Why Claude Code last refused each issue's agent, from its worktree's state files; the issue's own over its pull request's (#1293).
const refusalsOf = (rows: AgentRow[]) => {
  const found = new Map<number, Refusal>();
  for (const row of [...rows.filter(({ kind }) => kind === "pr"), ...rows.filter(({ kind }) => kind === "agent")]) {
    const issue = branchIssue(row.worktree);
    const refusal = parseRefusal(row.refusal);
    if (issue && refusal) { found.set(issue, refusal); }
  }
  return found;
};

const asked = (github: GitHub, repo: string, number: number) => gh.issueComments(github, repo, number).then(askedKevin, () => false);

// The marks tf's own pane gets from its loop, read from GitHub and the agents' worktrees. tf asks Kevin in a comment,
// on a stopped agent's issue or on the red issue its fixer gave up on, so those read the same as in tf (#580).
// Also each issue's open pull requests, for its note.
const issueMarks = async (github: GitHub, repo: string, cwd: string, red: Promise<number[]>) => {
  const marks: IssueMarks = noMarks();
  const closers = new Map<number, number[]>();
  const [merge, stateFiles, worktrees] = await Promise.all([
    gh.openPullRequestNumbers(github, repo).catch(() => ({ open: [] as number[], drafts: [] as number[] })),
    agentTable(cwd).then(({ rows }) => rows()).catch(() => []),
    agentIssues(cwd).catch(() => []),
  ]);
  // A worktree whose agent never wrote a state file still has an issue tf may have asked about.
  const agents = new Map(stateFiles.filter(({ kind }) => kind === "agent").map(row => [branchIssue(row.worktree), row]));
  const refusals = refusalsOf(stateFiles);
  const details = await gh.pullRequestDetails(github, repo, [...merge.open, ...merge.drafts]).catch(() => []);
  for (const pr of details) {
    for (const issue of pr.closes) {
      marks.inReview.add(issue);
      closers.set(issue, [...(closers.get(issue) ?? []), pr.number]);
      // A draft's conflicts are never shown.
      if (pr.conflicted && merge.open.includes(pr.number)) { marks.conflicted.add(issue); }
      if (gh.isStuck(pr)) { marks.stuck.add(issue); }
    }
  }
  await Promise.all([
    fixRuns(github, repo, marks, details),
    ...worktrees.map(async ({ issue: number, dir }) => {
      const row = agents.get(number);
      // The mod keeps the pid only while the subagent runs (#906).
      if (row?.state === "working" && processAlive(row.pid ?? undefined)) { marks.working.add(number); }
      else if (row?.state === "complete" && !marks.inReview.has(number) && (await commitsAhead(dir)) > 0) { marks.delivering.add(number); }
      else if (await asked(github, repo, number)) { marks.asking.add(number); }
    }),
  ]);
  await Promise.all((await red).map(async number => {
    if (await asked(github, repo, number)) { marks.phases.set(number, "question"); }
  }));
  return { marks, closers, refusals };
};

// The fixer's phase as tf's status row reads it once tf asked Kevin on a red issue (#612).
const withFixerPhase = async (github: GitHub, repo: string, main: MainState) => {
  const gaveUp = await Promise.all((main.fixing ?? []).map(number => asked(github, repo, number)));
  return gaveUp.includes(true) ? { ...main, phase: "question" as const } : main;
};

// Only a running tests run costs the extra read, and a failed read leaves the state without progress.
const withProgress = async (github: GitHub, repo: string, run: gh.Run | null, main: MainState): Promise<MainState> => {
  if (!run || run.status === "completed") { return main; }
  const progress = await gh.testsProgress(github, repo, run.headSha).catch(() => undefined);
  return progress ? { ...main, progress } : main;
};

// tf's pane notes what its loop did as it happens and keeps that in memory. A screen that isn't tf's own reads the
// same from tf's newest marked comment on the issue or on an open pull request that closes it.
const latestNote = (notes: TfNote[], shown: number, closers: number[]) =>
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

// What tf derives on a refresh, read once and changed by nothing: for a screen that isn't tf's own.
// A rate limit shows as tf's own pause line in place of main's state.
export const snapshot = async (cwd: string, { github, repo }: SignedIn) => {
  const config = await loadConfig(cwd);
  const { warning } = config;
  try {
    const main = readState(github, repo, cwd).then(async ({ run, ...read }) => withProgress(github, repo, run, await withFixerPhase(github, repo, read)));
    const marked = issueMarks(github, repo, cwd, main.then(({ fixing }) => fixing ?? [], () => []));
    const [state, issues, { marks, closers, refusals }, bar, due, notes, behind] = await Promise.all([
      main,
      paneIssues(github, repo).catch((error: unknown) => ({ error: message(error) })),
      marked,
      review(cwd, config),
      release(github, repo),
      tfNotes(github, repo).catch(() => []),
      behindOrigin(cwd),
    ]);
    const { testsDueFailure, ...mainState } = state;
    const shared = { repo, main: { ...mainState, ...mainLabel(mainState) }, warning, behind, warnings: warnings(behind, warning, testsDueFailure), review: bar, release: due };
    if ("error" in issues) { return { ...shared, issues: [], issuesError: issues.error }; }
    const note = (shown: number) => latestNote(notes, shown, closers.get(shown) ?? []);
    // The open pull requests that close each issue, so the mod offers no agent where tf's pull-request machine starts them (#938).
    const row = (listed: IssueStatus): IssueStatus & { pullRequests: number[]; asking?: true; refusal?: Refusal } =>
      Object.assign(listed, {
        pullRequests: closers.get(listed.number) ?? [],
        icon: stateIcon(listed, marks),
        status: issueState(listed, marks),
        note: note(listed.number),
        ...(refusals.has(listed.number) ? { refusal: refusals.get(listed.number) } : {}),
        ...(listed.state === "open" && (marks.phases.get(listed.number) === "question" || marks.asking.has(listed.number)) ? { asking: true as const } : {}),
        ...(listed.subIssues ? { subIssues: listed.subIssues.map(row) } : {}),
      });
    return { ...shared, issues: issues.map(row) };
  } catch (error) {
    if (gh.isRateLimit(error)) { return { repo, warning, warnings: warnings(undefined, warning), issues: [], error: pausedLine(error) }; }
    throw error;
  }
};

// Dispatched like tf's own runs, so the state machine sees an ordinary run.
export const dispatch = async (cwd: string, kind: gh.Kind) => {
  const token = await signIn();
  const app = await gh.readAppConfig(appConfigFile());
  await gh.startRun(gh.dispatchClient(token, app), await githubRepo(cwd), kind);
};

// The same read as `gh.issueComments`, which tf makes for each worktree's issue, so it is held for those.
const heldComments = (github: GitHub, repo: string, number: number) => {
  const [owner = "", name = ""] = repo.split("/");
  return github.rest.issues.listComments({ owner, repo: name, issue_number: number, per_page: 100 }).then(
    ({ data }) => data.map(comment => ({ author: comment.user?.login ?? "", createdAt: comment.created_at, body: comment.body ?? "" })),
    () => [],
  );
};

// Without its own read held, the issue's row in a list the loop read stands in, with the comments the loop read.
const listedDetail = async (github: GitHub, repo: string, number: number): Promise<gh.IssueDetail> => {
  const [listed, comments] = await Promise.all([
    listedIssue(github, repo, number),
    heldComments(github, repo, number),
  ]);
  if (!listed) { throw new Error(`#${number} is not in what tf's loop has read`); }
  return {
    number,
    title: listed.title,
    url: listed.html_url,
    state: listed.state === "closed" ? "closed" : "open",
    stateReason: listed.state_reason ?? undefined,
    author: listed.user?.login ?? "",
    labels: listed.labels.map(label => (typeof label === "string" ? label : (label.name ?? ""))).filter(Boolean),
    body: listed.body ?? "",
    comments,
  };
};

// One issue with its body, its comments and the newest pull request that closes it, for a screen that isn't tf's own
// to drill into. The loop answers it from what its reads hold (#1391).
export const drillIssue = async ({ github, repo }: SignedIn, number: number) => {
  const [detail, pullRequest, closing] = await Promise.all([
    gh.issueDetail(github, repo, number).catch(() => listedDetail(github, repo, number)),
    gh.issuePullRequest(github, repo, number).catch(() => undefined),
    gh.issuePullRequests(github, repo, number).catch(() => []),
  ]);
  return { ...detail, pullRequest, closingPullRequest: closing[0]?.url };
};

// The release the button offers, cut only while it is still the one offered: main may have moved since.
export const cutRelease = async (cwd: string, sha: string) => {
  const { github, repo } = await signedIn(cwd);
  const candidate = await gh.releaseCandidate(github, repo);
  if (!isDue(candidate) || candidate.sha !== sha) { throw new Error(`no release due at ${sha.slice(0, 7)}`); }
  const tag = releaseTag(sha);
  return `released ${tag} ${await gh.createRelease(github, repo, tag, sha)}`;
};

export const section = (title: string, lines: string[]) => (lines.length > 0 ? [`${title}:`, ...lines.map(line => `  ${line}`)] : [`${title}: none`]);

// Everything at once for a status question, as lines for a chat to read.
export const report = async (cwd: string, { github, repo }: SignedIn) => {
  const [main, issues, pullRequests, runs] = await Promise.all([
    readState(github, repo, cwd),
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

// `tf state` and `tf status` ask tf's loop, which reads with its one client, so only the loop's client talks to GitHub (#1159).
const NO_LOOP = "tf's loop did not answer: start it with `tf run`";

// The session the mod runs in, so the answer says whether it may write (#1281).
export const loopSnapshot = async (cwd: string, session?: string) => {
  const answer = await fromLoop(cwd, session ? `/state?session=${encodeURIComponent(session)}` : "/state");
  if (!answer) { throw new Error(NO_LOOP); }
  return answer;
};

export const loopIssue = async (cwd: string, number: number) => {
  const answer = await fromLoop(cwd, `/issue?number=${number}`);
  if (!answer) { throw new Error(NO_LOOP); }
  return answer;
};

export const loopReport = async (cwd: string) => {
  const lines = (await fromLoop(cwd, "/status"))?.lines as string[] | undefined;
  if (!lines) { throw new Error(NO_LOOP); }
  return lines;
};

import * as gh from "twilight-gh";
import { type Config, loadConfig, timing } from "./config.js";
import type { ConflictReactions } from "./conflicts.js";
import { currentState } from "./current-state.js";
import { type AgentRequests, requestAgent } from "./agent-requests.js";
import { entity, listen } from "./entity.js";
import { githubRepo } from "./github-repo.js";
import { issueAgentPrompt, issueMachines } from "./issue-machines.js";
import { type ClosedReactions, pullRequestEvents } from "./pull-request-events.js";
import { tickPullRequests } from "./pull-request-tick.js";
import { pausedLine, unlessRateLimit } from "./rate-limit.js";
import { isFull, reviewBar, reviewSize, unreviewedLines } from "./review-bar.js";
import { githubToken, NoClientIdError, type Verification } from "./token.js";

// tf's loop with no screen of its own: the machines, what reruns them and the pull request passes.
// A host draws what it reports. Pi's is extension.ts; `tf run` prints it (run.ts).

export interface Screen {
  // Nothing once signed in.
  signIn: (verification: Verification | undefined) => void;
  state: (text: string, running?: gh.Kind, fixing?: number[], lastRun?: number) => void;
  warn: (warning: string | undefined) => void;
  issues: (issues: gh.IssueStatus[]) => void;
  fail: (message: string) => void;
  review: (bar: { text: string; full: boolean }) => void;
  notify: (text: string) => void;
}

// The agents stay with the host until tf starts them itself (#544).
export interface Agents {
  onRed: (run: Pick<gh.Run, "id" | "url" | "headSha">, token: string, repo: string) => Promise<void>;
  tendFixer: (token: string, repo: string, fixing: number[], run: gh.Run | null) => Promise<void>;
  tend: (token: string, repo: string, config: Promise<Config | undefined>) => Promise<void>;
  showRed: (token: string, repo: string) => Promise<void>;
}

export interface Host {
  cwd: string;
  config?: () => Promise<Config>;
  screen: Screen;
  agents: Agents;
  afterState?: (token: string, repo: string) => Promise<unknown>;
  // START_AGENT and STOP_AGENT, which the Claude Code mod carries out (#805). Without them no issue machine runs.
  agentRequests?: AgentRequests;
  // Starts agents on pull requests that conflict or have new comments. Off while the old conflict resolvers run (#776).
  pullRequestAgents?: boolean;
}

export interface Reactions {
  // Absent when the host starts no resolver: a pass would mark pull requests as tried.
  conflicts?: ConflictReactions;
  closed: ClosedReactions;
  onError: (error: unknown) => void;
}

// The rip cord: what a full review bar does is undecided (#178). Stopping merges or runs changes the state machine, which needs Kevin's approval.
const pullRipCord = (_lines: number) => undefined;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const tfCore = ({ cwd, config = () => loadConfig(cwd), screen, agents, afterState, agentRequests, pullRequestAgents = false }: Host) => {
  const signIn = (verification: Verification) => screen.signIn(verification);
  const github = async () => gh.client(await githubToken(() => undefined));

  const signedIn = async () => {
    const token = await githubToken(signIn);
    const repo = await githubRepo(cwd);
    screen.signIn(undefined);
    return { token, repo };
  };

  // The main machine, plus what hangs off its state: the fixer, the red issues it marks, the release check.
  const runMain = async () => {
    let token: string;
    let repo: string;
    try {
      ({ token, repo } = await signedIn());
    } catch (error) {
      screen.signIn(undefined);
      screen.state(error instanceof NoClientIdError ? error.message : `error: ${message(error)}`);
      return;
    }
    await Promise.all([
      // After the state, so the release check never holds it up.
      // A broken config holds tf back, as a broken app config does, rather than running on guessed settings.
      config()
        .then(loaded => currentState(token, repo, loaded, run => agents.onRed(run, token, repo)).finally(() => screen.warn(loaded.warning)))
        .then(async ({ state: next, running, fixing, lastRun, run }) => {
          // Before the status, which shows the phase tend derives.
          if (next === "STOP" && fixing && fixing.length > 0) { await agents.tendFixer(token, repo, fixing, run); }
          screen.state(next, running, fixing, lastRun);
        }, (error: unknown) => screen.state(gh.isRateLimit(error) ? pausedLine(error) : `error: ${message(error)}`)).then(() => afterState?.(token, repo)),
      agents.showRed(token, repo).catch(unlessRateLimit(error => screen.fail(message(error)))),
    ]);
  };

  // The other machines leave a failed sign-in to main, so the status shows it once.
  const whenSignedIn = (run: (token: string, repo: string) => Promise<unknown>) => async () => {
    const found = await signedIn().catch(() => undefined);
    if (found) { await run(found.token, found.repo); }
  };

  // One issue machine per issue, from GitHub's events (#781). The timer stands for worktrees and agents' processes.
  let stopIssues: (() => void) | undefined;
  const runIssues = async (every: number, refresh: number) => {
    const found = await signedIn().catch(() => undefined);
    if (!found || stopped || !agentRequests) { return; }
    const { token, repo } = found;
    const failed = unlessRateLimit(error => screen.notify(`tf: issues: ${message(error)}`));
    const client = gh.client(token);
    const events = new gh.GH({ github: client, repo, interval: every, onError: failed });
    const issues = issueMachines({
      events,
      github: client,
      repo,
      cwd,
      launch: issue => requestAgent(agentRequests, `issue #${issue}`, () => issueAgentPrompt(client, repo, issue)),
      stop: issue => agentRequests.stop(`issue #${issue}`),
      onError: failed,
    });
    const timer = setInterval(() => void issues.tick(), refresh);
    stopIssues = () => {
      clearInterval(timer);
      issues.stop();
      void events.stop();
    };
  };

  // Every refresh tries again, so each failure is shown once.
  const pullRequestWarnings = new Set<string>();
  const pullRequestFailed = (number: number, error: unknown) => {
    const line = `tf: pull request #${number}: ${message(error)}`;
    if (!(gh.isRateLimit(error) || pullRequestWarnings.has(line))) { screen.notify(line); }
    pullRequestWarnings.add(line);
  };

  const showReview = async () => {
    try {
      const size = reviewSize(await loadConfig(cwd));
      const lines = await unreviewedLines(cwd);
      screen.review({ text: reviewBar(lines, size), full: isFull(lines, size) });
      if (isFull(lines, size)) { pullRipCord(lines); }
    } catch (error) {
      screen.review({ text: `review: ${message(error).split("\n")[0]}`, full: true });
    }
  };

  // One entity per machine; each reruns alone when one of its inputs changes (#448).
  const machines = {
    main: entity(runMain),
    pane: entity(whenSignedIn((token, repo) =>
      gh.paneIssues(gh.client(token), repo).then(screen.issues, unlessRateLimit(error => screen.fail(message(error)))))),
    // The pull request machine, once per open pull request (#782).
    pullRequests: entity(whenSignedIn((token, repo) =>
      tickPullRequests({ github: gh.client(token), repo, cwd, requests: pullRequestAgents ? agentRequests : undefined }, pullRequestFailed)
        .catch(unlessRateLimit(error => screen.notify(`tf: pull requests: ${message(error)}`))))),
    // Handled here, before tend awaits anything else: a broken config otherwise crashes Pi as an unhandled rejection.
    agents: entity(whenSignedIn((token, repo) => agents.tend(token, repo, loadConfig(cwd).catch(() => undefined)))),
    // Reads only git, so it shows while signed out.
    review: entity(showReview),
  };

  let stopped = false;
  let stopListening: (() => void) | undefined;
  let events: Awaited<ReturnType<typeof pullRequestEvents>> | undefined;

  const start = ({ conflicts, closed, onError }: Reactions) =>
    timing(cwd)
      .then(({ poll, refresh, watch: every }) => {
        // Stopped while the config loaded.
        if (stopped) { return; }
        const hub = gh.subscriptions({ github, repo: () => githubRepo(cwd) });
        const { main, pane: issues, pullRequests, agents: tendAgents, review } = machines;
        const stops = [
          // `refresh` stands for the clock (interval_ms) and the fixer's process.
          listen(hub, { endpoints: [gh.mainRunsEndpoint, gh.headEndpoint, gh.redIssuesEndpoint], watch: every, timer: refresh }, () => void main()),
          // The open issue list holds open PRs too, so a new or updated issue or PR shows within seconds (#441).
          listen(hub, { endpoints: [gh.openIssuesEndpoint], watch: every }, () => void issues()),
          // The timer stands for the pull request agents' processes and worktrees.
          listen(hub, { endpoints: [gh.openPullsEndpoint], watch: every, timer: refresh }, () => void pullRequests()),
          // Agents are processes in worktrees; the review bar reads git. No listener reaches either, so a timer does.
          listen(hub, { watch: every, timer: refresh }, () => void tendAgents()),
          listen(hub, { watch: every, timer: refresh }, () => void review()),
        ];
        void runIssues(every, refresh);
        stopListening = () => {
          for (const stop of stops) { stop(); }
          hub.stop();
          stopIssues?.();
          stopIssues = undefined;
        };
        return pullRequestEvents(cwd, signIn, onError, conflicts, closed, { hub, watch: every, poll }, () => void pullRequests());
      })
      .then(source => {
        if (source === undefined || stopListening === undefined) { return; }
        events = source;
        return source.start();
      })
      .catch(error => {
        // The status already reports a missing client id.
        if (!(error instanceof NoClientIdError)) { onError(error); }
      });

  return {
    machines,
    // A restart reruns every machine once.
    show: () => Promise.all(Object.values(machines).map(rerun => rerun())),
    start,
    stop: () => {
      stopped = true;
      stopListening?.();
      stopListening = undefined;
      events?.stop();
      events = undefined;
    },
  };
};

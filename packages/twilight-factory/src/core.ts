import * as gh from "twilight-gh";
import { epicMachine } from "twilight-machine";
import { type Config, loadConfig, timing } from "./config.js";
import type { ConflictReactions } from "./conflicts.js";
import { currentState } from "./current-state.js";
import { entity, listen } from "./entity.js";
import { githubRepo } from "./github-repo.js";
import { type ClosedReactions, pullRequestEvents } from "./pull-request-events.js";
import { pausedLine, unlessRateLimit } from "./rate-limit.js";
import { isFull, reviewBar, reviewSize, unreviewedLines } from "./review-bar.js";
import { githubToken, NoClientIdError, type Verification } from "./token.js";
import { forwardWebhooks } from "./webhooks.js";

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

export const tfCore = ({ cwd, config = () => loadConfig(cwd), screen, agents, afterState }: Host) => {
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

  // An open epic whose sub-issues are all closed is done (#442). The pane's refresh is the epic machine's input (#668).
  const closeEpics = async (token: string, repo: string, issues: gh.IssueStatus[]) => {
    try {
      const refresh = async function* refresh() { yield issues; };
      for await (const epics of epicMachine(refresh())) {
        await gh.closeDoneEpics(gh.client(token), repo, epics);
      }
    } catch (error) {
      unlessRateLimit(failure => screen.notify(`tf: close epic: ${message(failure)}`))(error);
    }
  };

  // Every refresh tries again, so each failure is shown once.
  const autoMergeWarnings = new Set<string>();
  const autoMergeFailed = (number: number, error: unknown) => {
    const line = `tf: auto-merge #${number}: ${message(error)}`;
    if (!(gh.isRateLimit(error) || autoMergeWarnings.has(line))) { screen.notify(line); }
    autoMergeWarnings.add(line);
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

  // One entity per machine; each reruns alone when one of its inputs changes (#448). See docs/state-machines.
  const machines = {
    main: entity(runMain),
    pane: entity(whenSignedIn((token, repo) => gh.paneIssues(gh.client(token), repo).then(issues => {
      screen.issues(issues);
      return closeEpics(token, repo, issues);
    }, unlessRateLimit(error => screen.fail(message(error)))))),
    autoMerge: entity(whenSignedIn((token, repo) =>
      gh.autoMergeOpen(gh.client(token), repo, autoMergeFailed).catch(unlessRateLimit(error => screen.notify(`tf: auto-merge: ${message(error)}`))))),
    // Handled here, before tend awaits anything else: a broken config otherwise crashes Pi as an unhandled rejection.
    agents: entity(whenSignedIn((token, repo) => agents.tend(token, repo, loadConfig(cwd).catch(() => undefined)))),
    // Reads only git, so it shows while signed out.
    review: entity(showReview),
  };

  let stopped = false;
  let stopListening: (() => void) | undefined;
  let events: Awaited<ReturnType<typeof pullRequestEvents>> | undefined;

  const forward = (hub: gh.Subscriptions, retry: number, onError: (error: unknown) => void) =>
    githubRepo(cwd).then(repo => forwardWebhooks(repo, hub, retry, onError)).catch((error: unknown) => {
      onError(error);
    });

  const start = ({ conflicts, closed, onError }: Reactions) =>
    timing(cwd)
      .then(async ({ poll, refresh, watch, webhooks }) => {
        // Stopped while the config loaded.
        if (stopped) { return; }
        const hub = gh.subscriptions({ github, repo: () => githubRepo(cwd) });
        // Webhooks carry the changes, so the poll only catches what they miss.
        const every = webhooks ? poll : watch;
        const stopForwarding = webhooks ? await forward(hub, poll, onError) : undefined;
        if (stopped) {
          stopForwarding?.();
          hub.stop();
          return;
        }
        const { main, pane: issues, autoMerge, agents: tendAgents, review } = machines;
        const stops = [
          // `refresh` stands for the clock (interval_ms) and the fixer's process.
          listen(hub, { endpoints: [gh.mainRunsEndpoint, gh.headEndpoint, gh.redIssuesEndpoint], watch: every, timer: refresh }, () => void main()),
          // The open issue list holds open PRs too, so a new or updated issue or PR shows within seconds (#441).
          listen(hub, { endpoints: [gh.openIssuesEndpoint], watch: every }, () => void issues()),
          listen(hub, { endpoints: [gh.openPullsEndpoint], watch: every }, () => void autoMerge()),
          // Agents are processes in worktrees; the review bar reads git. No listener reaches either, so a timer does.
          listen(hub, { watch: every, timer: refresh }, () => void tendAgents()),
          listen(hub, { watch: every, timer: refresh }, () => void review()),
        ];
        stopListening = () => {
          for (const stop of stops) { stop(); }
          stopForwarding?.();
          hub.stop();
        };
        return pullRequestEvents(cwd, signIn, onError, conflicts, closed, { hub, watch: every, poll });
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

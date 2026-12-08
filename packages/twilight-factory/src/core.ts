import * as gh from 'twilight-gh';
import { type Config, loadConfig, timing } from './config.js';
import type { ConflictReactions } from './conflicts.js';
import { currentState, greenHead, type Input, type MainInputs, mainInputs } from './current-state.js';
import { type AgentRequests, requestAgent, resumeIf } from './agent-requests.js';
import { closeAgentTable } from './agent-table.js';
import { entity, listen } from './entity.js';
import { githubRepo } from './github-repo.js';
import { issueMachines } from './issue-machines.js';
import { boundedTick } from './main-tick-bound.js';
import { type ClosedReactions, pullRequestEvents } from './pull-request-events.js';
import { pullRequestFacts } from './pull-request-facts.js';
import { addComment, type Comment, stopAgentEndWatches, tickPullRequestNumber, tickPullRequests } from './pull-request-tick.js';
import { pausedLine, unlessRateLimit } from './rate-limit.js';
import { tickScheduledAgents } from './scheduled-agents.js';
import { testWatch } from './test-run.js';
import { trainTick } from './train.js';
import { githubToken, NoClientIdError, type Verification } from './token.js';
import { type IssueStatus, paneIssues } from './pane-issues.js';
// tf's loop with no screen of its own: the machines, what reruns them and the pull request passes. A host draws what it reports. Pi's is extension.ts; `tf run` prints it (run.ts).
export interface Screen {
  // Nothing once signed in.
  signIn: (verification: Verification | undefined) => void;
  state: (text: string, running?: gh.Kind, fixing?: number[], lastRun?: number, timing?: { started?: string; typical?: number }) => void;
  warn: (warning: string | undefined) => void;
  issues: (issues: IssueStatus[]) => void;
  fail: (message: string) => void;
  notify: (text: string) => void;
}
// The agents stay with the host until tf starts them itself (#544).
export interface Agents {
  tend: (token: string, repo: string) => Promise<void>;
}
export interface Host {
  cwd: string;
  config?: () => Promise<Config>;
  screen: Screen;
  agents: Agents;
  afterState?: (github: ReturnType<typeof gh.client>, repo: string) => Promise<unknown>;
  // START_AGENT and STOP_AGENT, which the Claude Code mod carries out (#805). Without them no issue or pull request machine starts agents.
  agentRequests?: AgentRequests;
  // Reads what a screen's state shows, so the answers are held for it (#1391).
  readState?: (github: { github: ReturnType<typeof gh.client>; repo: string; main: Input }) => Promise<unknown>;
}
export interface Reactions {
  // Absent when the host shows no conflicts.
  conflicts?: ConflictReactions;
  closed: ClosedReactions;
  onError: (error: unknown) => void;
}
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const tfCore = ({ cwd, config = () => loadConfig(cwd), screen, agents, afterState, agentRequests, readState }: Host) => {
  const signIn = (verification: Verification) => screen.signIn(verification);
  // The loop's one client: every machine and the event sources read through it (#1158).
  let shared: { token: string; github: ReturnType<typeof gh.client> } | undefined;
  const clientFor = (token: string) => {
    if (shared?.token !== token) {
      shared = { token, github: gh.client(token) };
    }
    return shared.github;
  };
  const github = async () => clientFor(await githubToken(() => undefined));
  // A command waits on the socket's answer, so its reads skip the pacing of the client's pool (#724).
  let socket: typeof shared;
  const socketClient = (token: string) => {
    if (socket?.token !== token) {
      socket = { token, github: gh.client(token, {}, { paced: false }) };
    }
    return socket.github;
  };
  const helds = new Map<true | 'first', NonNullable<typeof shared>>();
  const heldClient = (token: string, mode: true | 'first') => {
    if (helds.get(mode)?.token !== token) {
      helds.set(mode, { token, github: gh.client(token, {}, { paced: false, held: mode }) });
    }
    return helds.get(mode)?.github as ReturnType<typeof gh.client>;
  };
  const signedIn = async () => {
    const token = await githubToken(signIn);
    const repo = await githubRepo(cwd);
    screen.signIn(undefined);
    return { token, repo };
  };
  // A held read waits for the loop's first state read, so it finds that read's answers (#1391).
  const stateRead = Promise.withResolvers<void>();

  // Main's one GH, which reruns main and the state read on each change (#1390); a new sign-in or repo gets a new one.
  let mainSource: { client: ReturnType<typeof gh.client>; repo: string; inputs: Promise<MainInputs> } | undefined;
  const inputsFor = (token: string, repo: string) => {
    const client = clientFor(token);
    if (mainSource?.client === client && mainSource.repo === repo) {
      return mainSource.inputs;
    }
    void mainSource?.inputs.then(
      old => old.stop(),
      () => undefined,
    );
    const inputs = timing(cwd).then(({ watch }) => {
      if (stopped) {
        throw new Error('tf stopped');
      }
      return mainInputs(client, repo, watch, () => void Promise.all([machines.main(), machines.state(), events?.pull()]));
    });
    inputs.catch(() => {
      if (mainSource?.inputs === inputs) {
        mainSource = undefined;
      }
    });
    mainSource = { client, repo, inputs };
    return inputs;
  };

  const tests = testWatch(unlessRateLimit(error => screen.notify(`tf: tests: ${message(error)}`)));
  // Each reason once, as a skip repeats on every tick of its grace.
  let lastSkip: string | undefined;
  const skipped = (reason: string) => {
    if (reason !== lastSkip) {
      screen.notify(`tf: main: GO did not dispatch: ${reason}`);
    }
    lastSkip = reason;
  };

  // The system machine, plus what hangs off its state: the red issues' fixes it labels, the release check.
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
    // After the state, so the release check never holds it up.
    // A broken config holds tf back, as a broken app config does, rather than running on guessed settings.
    await config()
      .then(async loaded => currentState(token, await inputsFor(token, repo), cwd, skipped).finally(() => screen.warn(loaded.warning)))
      .then(
        ({ state: next, running, fixing, lastRun, started, typical }) => screen.state(next, running, fixing, lastRun, { started, typical }),
        (error: unknown) => screen.state(gh.isRateLimit(error) ? pausedLine(error) : `error: ${message(error)}`),
      )
      .then(() => afterState?.(clientFor(token), repo));
  };

  // The other machines leave a failed sign-in to main, so the status shows it once.
  const whenSignedIn = (run: (token: string, repo: string) => Promise<unknown>) => async () => {
    const found = await signedIn().catch(() => undefined);
    if (found) {
      await run(found.token, found.repo);
    }
  };

  // One issue machine per issue, from GitHub's events (#781). The timer stands for worktrees and agents' processes.
  let stopIssues: (() => void) | undefined;
  // The issue-to-PR map on the issue machines' GH, which the scheduled machine reads too (#1158, #1468).
  let pullRequestMap: gh.IssuePullRequestMap | undefined;
  const runIssues = async (every: number, refresh: number): Promise<void> => {
    const found = await signedIn().catch(() => undefined);
    if (stopped || !agentRequests) {
      return;
    }
    if (!found) {
      const retry = setTimeout(() => void runIssues(every, refresh), refresh);
      stopIssues = () => clearTimeout(retry);
      return;
    }
    const { token, repo } = found;
    const failed = unlessRateLimit(error => screen.notify(`tf: issues: ${message(error)}`));
    const client = clientFor(token);
    const events = new gh.GH({ github: client, repo, interval: every, onError: failed });
    const issues = issueMachines({
      events,
      github: client,
      repo,
      cwd,
      launch: (issue, labels) => requestAgent(agentRequests, { kind: 'issue', number: issue, ...resumeIf(labels.includes(gh.RED_LABEL)) }),
      stop: issue => agentRequests.stop(`issue #${issue}`),
      onError: failed,
      config,
    });
    const map = gh.issuePullRequestMap(events, client, repo);
    pullRequestMap = map;
    const timer = setInterval(() => void issues.tick(), refresh);
    stopIssues = () => {
      clearInterval(timer);
      issues.stop();
      map.stop();
      if (pullRequestMap === map) {
        pullRequestMap = undefined;
      }
      void events.stop();
    };
  };

  // Every refresh tries again, so each failure is shown once.
  const pullRequestWarnings = new Set<string>();
  const pullRequestFailed = (number: number, error: unknown) => {
    const line = `tf: pull request #${number}: ${message(error)}`;
    if (!(gh.isRateLimit(error) || pullRequestWarnings.has(line))) {
      screen.notify(line);
    }
    pullRequestWarnings.add(line);
  };

  // Pull requests whose events asked for their machine alone (#1112), and whether every open one's is due.
  const eventPullRequests = new Set<number>();
  let everyPullRequest = false;
  // Each open pull request's comments, from one read and then gh's events.
  const pullRequestComments = new Map<number, Comment[]>();
  // Each open pull request's run, gate and commit dates, from one read and then gh's events (#1402).
  const facts = pullRequestFacts();
  const runPullRequests = entity(
    whenSignedIn(async (token, repo) => {
      const tick = {
        github: clientFor(token),
        repo,
        cwd,
        requests: agentRequests,
        onAgentEnd: (number: number) => void pullRequest(number),
        comments: pullRequestComments,
        facts,
        config,
      };
      const every = everyPullRequest;
      const numbers = [...eventPullRequests];
      everyPullRequest = false;
      eventPullRequests.clear();
      if (every) {
        await tickPullRequests(tick, pullRequestFailed).catch(unlessRateLimit(error => screen.notify(`tf: pull requests: ${message(error)}`)));
        return;
      }
      for (const number of numbers) {
        await tickPullRequestNumber(tick, number).catch((error: unknown) => pullRequestFailed(number, error));
      }
    }),
  );
  // One run at a time, so an event's run never overlaps the tick over every open pull request.
  const pullRequest = (number?: number) => {
    if (number === undefined) {
      everyPullRequest = true;
    } else {
      eventPullRequests.add(number);
    }
    return runPullRequests();
  };

  // One entity per machine; each reruns alone when one of its inputs changes (#448).
  const machines = {
    main: entity(boundedTick(runMain, seconds => screen.state(`error: main's tick did not finish in ${seconds}s`))),
    pane: entity(
      whenSignedIn((token, repo) =>
        paneIssues(clientFor(token), repo).then(
          screen.issues,
          unlessRateLimit(error => screen.fail(message(error))),
        ),
      ),
    ),
    // The pull request machine, once per open pull request (#782).
    pullRequests: () => pullRequest(),
    agents: entity(whenSignedIn((token, repo) => agents.tend(token, repo))),
    // The scheduled machine, once per agent in agents/ (#1125).
    scheduled: entity(
      whenSignedIn(async (token, repo) => {
        const pullRequests = pullRequestMap;
        if (!(agentRequests && pullRequests)) {
          return;
        }
        const launch = (name: string) => requestAgent(agentRequests, { kind: 'agent', name });
        // An open red issue marks main's tests as failing.
        const failing = () =>
          inputsFor(token, repo)
            .then(({ first }) => first('main.red_issues'))
            .then(issues => issues.length > 0);
        await tickScheduledAgents(
          { github: clientFor(token), repo, cwd, launch, pullRequests, failing },
          unlessRateLimit(error => screen.notify(`tf: scheduled agents: ${message(error)}`)),
        );
      }),
    ),
    train: entity(
      whenSignedIn((token, repo) =>
        trainTick({ cwd, github: clientFor(token), repo, config }).catch(unlessRateLimit(error => screen.notify(`tf: train: ${message(error)}`))),
      ),
    ),
    // What a screen's state shows, read here so a screen's read sends nothing (#1391).
    state: entity(
      whenSignedIn(async (token, repo) => {
        await readState?.({ github: socketClient(token), repo, main: (await inputsFor(token, repo)).first })
          .catch(unlessRateLimit(error => screen.notify(`tf: state: ${message(error)}`)))
          .finally(stateRead.resolve);
      }),
    ),
  };

  let stopped = false;
  let stopListening: (() => void) | undefined;
  let events: Awaited<ReturnType<typeof pullRequestEvents>> | undefined;

  const start = ({ conflicts, closed, onError }: Reactions) =>
    timing(cwd)
      .then(({ poll, refresh, watch: every }) => {
        // Stopped while the config loaded.
        if (stopped) {
          return;
        }
        const hub = gh.subscriptions({ github, repo: () => githubRepo(cwd) });
        const { main, pane: issues, pullRequests, agents: tendAgents, scheduled, train, state } = machines;
        const stops = [
          // Main's own GH reruns it when its runs, head or red issues change; `refresh` stands for the clock.
          listen(hub, { watch: every, timer: refresh }, () => void main()),
          // The open issue list holds open PRs too, so a new or updated issue or PR shows within seconds (#441).
          listen(hub, { endpoints: [gh.openIssuesEndpoint], watch: every }, () => void issues()),
          // The timer stands for the pull request agents' processes and worktrees.
          listen(hub, { endpoints: [gh.openPullsEndpoint], watch: every, timer: refresh }, () => void pullRequests()),
          // Agents are processes in worktrees. No listener reaches them, so a timer does.
          listen(hub, { watch: every, timer: refresh }, () => void tendAgents()),
          // The timer stands for git: main's head and the train branch.
          listen(hub, { endpoints: [gh.openPullsEndpoint], watch: every, timer: refresh }, () => void train()),
          // A cron and the agents' state files: the clock stands for both.
          listen(hub, { watch: every, timer: refresh }, () => void scheduled()),
          // Only gh events, no timer (#1391). Main's GH reruns it on main's changes.
          listen(hub, { endpoints: [gh.openIssuesEndpoint, gh.openPullsEndpoint, gh.recentCommentsEndpoint], watch: every }, () => void state()),
        ];
        void runIssues(every, refresh);
        stopListening = () => {
          stopAgentEndWatches();
          for (const stop of stops) {
            stop();
          }
          hub.stop();
          stopIssues?.();
        };
        return githubToken(signIn).then(token =>
          pullRequestEvents(
            cwd,
            signIn,
            onError,
            conflicts,
            closed,
            { hub, watch: every, poll, github: clientFor(token), green: () => greenHead(signedIn, inputsFor) },
            number => void pullRequest(number),
            comment => addComment(pullRequestComments, comment),
            facts,
          ),
        );
      })
      .then(source => {
        if (source === undefined || stopListening === undefined) {
          return;
        }
        events = source;
        return source.start();
      })
      .catch(error => {
        // The status already reports a missing client id.
        if (!(error instanceof NoClientIdError)) {
          onError(error);
        }
      });

  return {
    machines,
    // For the loop's socket, so a command asks the loop rather than GitHub.
    gitHub: async () => {
      const { token, repo } = await signedIn();
      return { github: socketClient(token), repo, main: (await inputsFor(token, repo)).first };
    },
    // Sends nothing: answers from what the loop's own reads hold (#1391). With "first", sends only what they don't (#1403).
    heldGitHub: async (mode: true | 'first' = true) => {
      const { token, repo } = await signedIn();
      await stateRead.promise;
      return { github: heldClient(token, mode), repo, main: (await inputsFor(token, repo)).first };
    },
    testEvents: async () => tests.events(await signedIn().then(({ token, repo }) => ({ github: clientFor(token), repo })), (await timing(cwd)).watch),
    // A restart reruns every machine once.
    show: () => Promise.all(Object.values(machines).map(rerun => rerun())),
    start,
    stop: () => {
      stopped = true;
      stopListening?.();
      stopListening = undefined;
      events?.stop();
      events = undefined;
      void mainSource?.inputs.then(
        old => old.stop(),
        () => undefined,
      );
      mainSource = undefined;
      tests.stop();
      closeAgentTable(cwd);
    },
  };
};

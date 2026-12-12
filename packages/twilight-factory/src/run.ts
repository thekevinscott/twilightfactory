// biome-ignore-all lint/style/noExcessiveLinesPerFile: at the limit before #3669's pause; split it in its own change.
import * as gh from 'twilight-gh';
import { closeSuperseded } from './agent-owner.js';
import { agentIssues } from './agent-worktree.js';
import { watchCode } from './code-version.js';
import { activeSession, type LoopReads, loopAnswers, serveActiveSession } from './active-session.js';
import { agentPrompt } from './agent-prompt.js';
import { journalRequests } from './agent-requests.js';
import { timing } from './config.js';
import { tfCore } from './core.js';
import { onRan } from './entity.js';
import { githubRepo } from './github-repo.js';
import { followMachines } from './machine-states.js';
import { pauseControl } from './loop-pause.js';
import { type IssueQuery, issueBackend } from './issue-backend.js';
import { orMissing } from './missing.js';
import { queueReader } from './queue.js';
import { storeTimedOut } from './run-annotations.js';
import { PAUSED } from './rate-limit.js';
import { cutRelease, dispatch, report, snapshot } from './state.js';
import { closedIssues } from './pane-issues.js';
import { githubToken } from './token.js';
import { afterPullRunning } from './worktrees.js';

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const HOUR = 60 * 60 * 1000;

// Loaded on the review site's first read, so the loop starts without marked.
const reviewFiles = () => import('./review-files.js');
const repoFiles = () => import('./repo-files.js');
const settingsModule = () => import('./settings.js');
const scheduledModule = () => import('./scheduled-agents.js');

// The token's rate limit is shared with every agent, so the journal shows what tf's own share goes to (#1114).
// The loop restarts on every merge, so the counts also print on exit and at the limit, or they'd never print (#1140).
const logCalls = (when: string, onError: (error: unknown) => void) =>
  githubToken(() => undefined).then(token => {
    const { pr, issue, run, graphql, other } = gh.takeCalls(token);
    process.stdout.write(`github calls: ${when}: pr ${pr}, issue ${issue}, run ${run}, graphql ${graphql}, other ${other}\n`);
    const callers = gh.takeCallers(token);
    if (callers.length > 0) {
      const spent = callers.map(([caller, count]) => [caller, count].join(' ')).join(', ');
      process.stdout.write(`github calls by caller: ${when}: ${spent}\n`);
    }
  }, onError);

// Each `changed:` line makes the mod read all of GitHub again in a new process, with no ETags to make it free. So a
// burst of changes prints one line at once and one when the burst ends, a dozen watches apart at most (#1139).
const FOLD_WATCHES = 12;

const folded = (cwd: string, write: () => void) => {
  let every = 0;
  timing(cwd).then(
    ({ watch }) => {
      every = watch * FOLD_WATCHES;
    },
    () => undefined,
  );
  let waiting: NodeJS.Timeout | undefined;
  let pending = false;
  const fire = () => {
    write();
    waiting = setTimeout(() => {
      waiting = undefined;
      if (pending) {
        pending = false;
        fire();
      }
    }, every);
  };
  return () => {
    if (waiting) {
      pending = true;
      return;
    }
    fire();
  };
};

// tf's loop with no screen: it prints what a screen would show, each line once until it changes.
// The Claude Code mod runs the issue agents from the `agent:` lines START_AGENT and STOP_AGENT print (#805).
export const run = (cwd: string, { ticks = false }: { ticks?: boolean } = {}) => {
  const onError = (error: unknown) => process.stderr.write(`tf: ${message(error)}\n`);
  const last = new Map<string, string>();
  const print = (kind: string, text: string | undefined) => {
    if (last.get(kind) === text) {
      return;
    }
    last.set(kind, text ?? '');
    if (text !== undefined) {
      process.stdout.write(`${kind}: ${text}\n`);
    }
  };
  const changedIssues = folded(cwd, () => process.stdout.write('changed: issues\n'));
  const newCore = () =>
    tfCore({
      cwd,
      agentRequests: journalRequests(line => process.stdout.write(line)),
      ...(ticks ? { ticked: (machine: string, count: number) => process.stdout.write(`tick: ${machine} ${count}\n`) } : {}),
      // The pane reads the release on offer on its next refresh, which a `changed:` line starts.
      releasesChanged: () => process.stdout.write('changed: releases\n'),
      readState: signedIn => Promise.all([snapshot(cwd, signedIn), closedIssues(signedIn.github, signedIn.repo).catch(() => [])]),
      screen: {
        signIn: verification => print('sign in', verification && `enter ${verification.userCode} at ${verification.verificationUri}`),
        state: (text, running) => {
          if (text.startsWith(PAUSED) && !last.get('main')?.startsWith(PAUSED)) {
            void logCalls('at rate limit', onError);
          }
          print('main', running ? `${text} (${running} run in progress)` : text);
        },
        warn: warning => print('warning', warning),
        // The pane machine reruns only when GitHub's open issue list changes; the Claude Code mod refreshes on this line (#670).
        issues: issues => {
          print('issues', `${issues.length} open`);
          changedIssues();
        },
        fail: text => print('issues', text),
        notify: text => process.stdout.write(`${text}\n`),
      },
      agents: {
        tend: async (token, repo) => {
          const found = await agentIssues(cwd).catch((error: unknown) => {
            onError(error);
            return [];
          });
          await closeSuperseded(
            gh.client(token, {}, { background: true }),
            repo,
            found.map(({ issue }) => issue),
          ).catch(onError);
        },
      },
    });
  let core = newCore();
  // The review site's open toast streams; only while a page listens (#2109).
  const noticeListeners = new Set<(line: string) => void>();
  const printNotice = (text: string) => {
    const line = `notice: ${text}`;
    process.stdout.write(`${line}\n`);
    for (const listener of noticeListeners) {
      listener(line);
    }
  };
  const startCore = () => {
    void core.show();
    void core.start({ closed: { onNotice: printNotice, onBuilt: () => undefined }, onError });
  };
  const readQueue = queueReader(async () => core.gitHub());
  const reads: LoopReads = {
    state: async () => snapshot(cwd, await core.heldGitHub()),
    status: async () => report(await core.gitHub()),
    // Sends the issue's own read when the loop holds none, so the view shows its body and comments.
    machine: async (query: URLSearchParams) => (await import('./machine-views.js')).machineView(cwd, query),
    issue: async (number: number) => orMissing(`issue #${number}`, async () => issueBackend(await core.heldGitHub('first'), cwd).show(number)),
    issues: async (query: IssueQuery) => ({ issues: await issueBackend(await core.heldGitHub('first'), cwd).list(query) }),
    prompt: async (kind: 'issue' | 'pr', number: number) => {
      const { github, repo } = await core.heldGitHub('first');
      return { prompt: await orMissing(`${kind === 'pr' ? 'pull request' : 'issue'} #${number}`, () => agentPrompt(github, repo, kind, number, cwd)) };
    },
    agentPrompt: async (name: string) => ({
      prompt: await orMissing(`scheduled agent ${name} in agents/`, async () => (await scheduledModule()).scheduledAgentPrompt(cwd, name)),
    }),
    settings: {
      list: async () => (await settingsModule()).listSettings(cwd),
      set: async (key: string, value: unknown) => {
        await (await settingsModule()).writeSetting(cwd, key, value);
        return {};
      },
    },
    agents: async () => (await scheduledModule()).listScheduledAgents(cwd),
    live: async () => {
      const session = await activeSession(await githubRepo(cwd)).catch(() => undefined);
      return (await import('./live-agents.js')).liveAgents(cwd, session);
    },
    runAgent: async (name: string) => (await scheduledModule()).requestScheduledRun(cwd, name),
    test: async (sha: string, args: string[]) => {
      const [{ testRemotely }, { github, repo }, events] = await Promise.all([import('./test-run.js'), core.gitHub(), core.testEvents()]);
      return testRemotely({ cwd, github, repo, events }, sha, args);
    },
    reviews: {
      list: async () => (await reviewFiles()).listReviewFiles(cwd),
      image: async (hash: string, name: string) => (await reviewFiles()).reviewImagePath(cwd, hash, name),
      mark: async (hashes: string[]) => (await reviewFiles()).markReviewFilesReviewed(cwd, hashes),
      fileIssue: async (hash: string, text: string) => (await reviewFiles()).fileReviewIssue(cwd, hash, text),
      changed: async (seen: number) => (await reviewFiles()).reviewChanges(cwd, seen),
      diff: async (hash: string) => (await reviewFiles()).reviewDiff(cwd, hash),
      pullRequest: async (hash: string) => (await reviewFiles()).reviewPullRequest(cwd, hash),
    },
    files: async (file: string) => {
      const entry = await (await repoFiles()).repoEntry(cwd, file);
      if (entry === undefined) {
        return;
      }
      const repo = await githubRepo(cwd);
      return { repo: repo.split('/').at(-1), ...entry };
    },
    start: async (number: number) => {
      await (await import('./claim.js')).claim(cwd, number, async () => core.gitHub());
      return { number };
    },
    icebox: async (number: number, on: boolean) => {
      const { github, repo } = await core.gitHub();
      await (on ? gh.addLabel : gh.removeLabel)(github, repo, number, gh.ICEBOX_LABEL);
      return { number, iceboxed: on };
    },
    close: async (number: number, pullRequests: number[]) => {
      await (await import('./close.js')).closeIssue(cwd, number, pullRequests, async () => core.gitHub());
      return { number };
    },
    release: async (sha: string) => ({ message: await cutRelease(cwd, sha, async () => core.gitHub(), storeTimedOut(cwd)) }),
    startTrain: async (pulls: number[]) => {
      await (await import('./train-ask.js')).askForTrain(cwd, pulls);
      void core.machines.train();
      return { asked: true };
    },
    dispatch: async (kind: 'plain') => {
      await dispatch(cwd, kind);
      return { kind };
    },
    notices: listener => {
      noticeListeners.add(listener);
      return () => noticeListeners.delete(listener);
    },
    machines: followMachines,
    system: async () => {
      const [{ github, repo, main, trainRun }, signedIn] = await Promise.all([core.heldGitHub('first'), core.heldGitHub()]);
      // Open issues by the status tf's pane shows them in, from the same held read (#2534).
      const issues = async () => {
        const { issues: listed } = await snapshot(cwd, signedIn);
        return listed.filter(({ state }) => state === 'open').map(({ status }) => status);
      };
      return (await import('./system-view.js')).systemView(cwd, github, repo, main, signedIn.github, trainRun, issues);
    },
    failing: async since => {
      const [{ github, repo }, { dayStart, failingSpells }] = await Promise.all([core.gitHub(), import('./failing.js')]);
      return failingSpells(await gh.mainVerdicts(github, repo, dayStart(since)), since);
    },
    analytics: async () => {
      // Four weeks of merges at their own minute, so the charts zoom out to weeks; the tables and agent starts keep their week (#3214, #3219).
      const [{ throughput, daysAgo }, { bugIssues, issueOpenings }] = await Promise.all([import('./throughput.js'), import('./issue-files.js')]);
      const filed = async () => (await import('./filed.js')).issuesFiled(cwd, `${daysAgo(27)}T00:00:00Z`);
      const [{ days, merges, agents, bugs, tokens }, queue, issues] = await Promise.all([
        Promise.all([issueOpenings(cwd).catch(() => ({})), bugIssues(cwd)]).then(([openings, found]) =>
          throughput(cwd, daysAgo(27), openings, found, daysAgo(6)),
        ),
        readQueue(new Date(`${daysAgo(27)}T00:00:00`).toISOString()).catch((error: unknown) => {
          onError(error);
          return [];
        }),
        filed().catch((error: unknown) => {
          onError(error);
          return [];
        }),
      ]);
      const week = new Date(`${daysAgo(6)}T00:00:00`).toISOString();
      return {
        throughput: days.filter(({ day }) => day >= daysAgo(6)),
        events: merges.map(({ at, lines, issue, leadMinutes }) => ({ at, lines, issue, leadMinutes })),
        queue,
        agents: agents
          .map(({ target, starts, restarts, at }) => {
            const inWeek = at.filter(time => time >= week);
            const firstInWeek = starts > restarts && at[0] !== undefined && at[0] >= week;
            return { target, starts: inWeek.length, restarts: inWeek.length - (firstInWeek ? 1 : 0), at: inWeek };
          })
          .filter(({ starts }) => starts > 0)
          .sort((a, b) => b.starts - a.starts || a.target.localeCompare(b.target, 'en', { numeric: true })),
        bugs: bugs.filter(({ day }) => day >= daysAgo(6)),
        tokens,
        filed: issues,
      };
    },
    flakes: async since => (await import('./flakes.js')).flakes(cwd, since),
    openings: async () => ({ openings: await (await import('./issue-files.js')).issueOpenings(cwd) }),
    bugIssues: async () => ({ issues: await (await import('./issue-files.js')).bugIssues(cwd) }),
    systemChanges: onRan,
    ...pauseControl({
      cwd,
      stop: () => core.stop(),
      start: () => {
        core = newCore();
        startCore();
      },
      forgetPrinted: () => last.clear(),
    }),
  };
  // A second loop for the repository would unlink the running one's socket and act on GitHub beside it (#1635).
  const serving = githubRepo(cwd).then(async repo => {
    if (await loopAnswers(repo)) {
      process.stderr.write(`tf: a loop for ${repo} already runs; this one exits\n`);
      // biome-ignore lint/nursery/noProcessExit: nothing has started yet, and the running loop is the one to keep.
      process.exit(1);
    }
    serveActiveSession(repo, reads);
  }, onError);
  setInterval(() => void logCalls('last hour', onError), HOUR).unref();
  // No Pi here to reload into, so the loop exits on new code and whoever started it starts it again: the mod does each refresh.
  let exiting = false;
  // Exiting mid-build would kill after_pull with the loop and leave a half-built dist to start on (#1174).
  watchCode(async () => {
    if (exiting || afterPullRunning()) {
      return;
    }
    exiting = true;
    process.stdout.write('tf: exiting: its code changed\n');
    await logCalls('at exit', onError);
    // biome-ignore lint/nursery/noProcessExit: the loop's timers never end, and exiting is how it restarts on new code.
    process.exit(0);
  });
  void serving.then(startCore);
};

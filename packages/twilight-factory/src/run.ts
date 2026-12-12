import { activeSession, type LoopReads, loopAnswers, serveActiveSession } from './active-session.js';
import { onRan } from './entity.js';
import { githubRepo } from './github-repo.js';
import type { loopCore } from './loop-core.js';
import { followMachines } from './machine-states.js';
import { orMissing } from './missing.js';

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// Loaded on the review site's first read, so the loop starts without marked.
const reviewFiles = () => import('./review-files.js');
const repoFiles = () => import('./repo-files.js');
const settingsModule = () => import('./settings.js');
const scheduledModule = () => import('./scheduled-agents.js');

type CoreReads = ReturnType<typeof loopCore>;

// tf's loop with no screen: it prints what a screen would show, each line once until it changes.
// The Claude Code mod runs the issue agents from the `agent:` lines START_AGENT and STOP_AGENT print (#805).
export const run = (cwd: string, { ticks = false }: { ticks?: boolean } = {}) => {
  const onError = (error: unknown) => process.stderr.write(`tf: ${message(error)}\n`);
  // The review site's open toast streams; only while a page listens (#2109).
  const noticeListeners = new Set<(line: string) => void>();
  const printNotice = (text: string) => {
    const line = `notice: ${text}`;
    process.stdout.write(`${line}\n`);
    for (const listener of noticeListeners) {
      listener(line);
    }
  };
  // The machines and GitHub's client load once the socket listens, so a command that reads neither answers while they
  // load, and one that reads them waits (#3659).
  const loaded = Promise.withResolvers<CoreReads>();
  const later = <Key extends keyof CoreReads>(key: Key) =>
    (async (...args: unknown[]) => ((await loaded.promise)[key] as (...each: unknown[]) => Promise<unknown>)(...args)) as CoreReads[Key];
  const reads: LoopReads = {
    state: later('state'),
    status: later('status'),
    // Sends the issue's own read when the loop holds none, so the view shows its body and comments.
    machine: async (query: URLSearchParams) => (await import('./machine-views.js')).machineView(cwd, query),
    issue: later('issue'),
    issues: later('issues'),
    prompt: later('prompt'),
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
    test: later('test'),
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
    start: later('start'),
    icebox: later('icebox'),
    close: later('close'),
    release: later('release'),
    startTrain: later('startTrain'),
    dispatch: later('dispatch'),
    notices: listener => {
      noticeListeners.add(listener);
      return () => noticeListeners.delete(listener);
    },
    machines: followMachines,
    system: later('system'),
    failing: later('failing'),
    analytics: later('analytics'),
    flakes: async since => (await import('./flakes.js')).flakes(cwd, since),
    openings: async () => ({ openings: await (await import('./issue-files.js')).issueOpenings(cwd) }),
    bugIssues: async () => ({ issues: await (await import('./issue-files.js')).bugIssues(cwd) }),
    systemChanges: onRan,
    pause: later('pause'),
    resume: later('resume'),
  };
  // A second loop for the repository would unlink the running one's socket and act on GitHub beside it (#1635).
  const serving = githubRepo(cwd).then(async repo => {
    if (await loopAnswers(repo)) {
      process.stderr.write(`tf: a loop for ${repo} already runs; this one exits\n`);
      // biome-ignore lint/nursery/noProcessExit: nothing has started yet, and the running loop is the one to keep.
      process.exit(1);
    }
    // Under `--ticks` only: the count of state reads must include the first, and settles.ts loads GitHub's client.
    if (ticks) {
      Object.assign(reads, (await import('./tick-lines.js')).tickServing(true));
    }
    serveActiveSession(repo, reads);
  }, onError);
  // A failed load rejects unhandled, so cli.ts's crash handler rebuilds and exits, as a failed static import did (#1176).
  void serving.then(() => import('./loop-core.js')).then(core => loaded.resolve(core.loopCore(cwd, { ticks, onError, printNotice })));
};

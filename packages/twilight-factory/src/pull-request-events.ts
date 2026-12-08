import * as gh from 'twilight-gh';
import { type ConflictReactions, conflictPass } from './conflicts.js';
import { addClosed, closedByBranch } from './closed-pull-requests.js';
import { entity, listen } from './entity.js';
import { githubRepo } from './github-repo.js';
import { addCheck, addHead, addRun, type PullRequestFacts } from './pull-request-facts.js';
import { githubToken, type Verification } from './token.js';
import { loadConfig } from './config.js';
import { closedBranches, fetchedRef, followGreen, pullMain, sweepWorktrees } from './worktrees.js';

type GitHub = ReturnType<typeof gh.client>;

export interface ClosedReactions {
  onNotice: (text: string) => void;
  // after_pull rebuilt the checkout tf runs from.
  onBuilt: () => void;
}

// main's last green commit, when tf runs from it: GitHub's green branch moves to it, and .worktrees/green checks it out (#1698).
const greenLines = async (cwd: string, github: GitHub, repo: string, green: (() => Promise<string | undefined>) | undefined) => {
  if (!green || (await loadConfig(cwd).catch(() => undefined))?.run_from !== 'green') {
    return [];
  }
  const sha = await green().catch(() => undefined);
  if (!sha) {
    return [];
  }
  const short = sha.slice(0, 7);
  const known = await fetchedRef(cwd, `refs/remotes/origin/${gh.GREEN_BRANCH}`);
  const moved =
    known === sha
      ? []
      : [
          await gh.moveGreenBranch(github, repo, sha).then(
            () => `moved ${gh.GREEN_BRANCH} to ${short}`,
            (error: unknown) => `did not move ${gh.GREEN_BRANCH}: ${error instanceof Error ? error.message : String(error)}`,
          ),
        ];
  return [...moved, ...(await followGreen(cwd, sha)).lines];
};

// Each pass reads the recent pull requests and reacts to what they say now, so a merge made while tf was down counts too.
const closedPullRequests = (cwd: string, github: GitHub, repo: string, { onNotice, onBuilt }: ClosedReactions, green?: () => Promise<string | undefined>) => {
  // Screen-only: a line is shown when it first appears, not again while later passes repeat it.
  let shown = new Set<string>();
  return entity(async () => {
    const recent = await gh.recentPullRequests(github, repo);
    const pulled = await pullMain(cwd);
    // A pull with nothing new prints nothing, so after a failed one it says main pulled again, which clears the pane's label (#1826).
    if (pulled.lines.length === 0 && [...shown].some(line => line.startsWith('did not pull main: '))) {
      pulled.lines.push('pulled main: already up to date');
    }
    const notify = (fresh: string[]) => {
      for (const line of fresh) {
        if (!shown.has(line)) {
          onNotice(line);
        }
      }
    };
    // Shown before the sweep: tf may exit on its new code as soon as after_pull ends (#1174).
    notify(pulled.lines);
    const lines = [...pulled.lines, ...(await greenLines(cwd, github, repo, green)), ...(await sweepWorktrees(cwd, closedBranches(recent)))];
    notify(lines.slice(pulled.lines.length));
    shown = new Set(lines);
    if (pulled.built) {
      onBuilt();
    }
  });
};

export interface Watches {
  hub: gh.Subscriptions;
  // ms between polls of the endpoints the passes read, and of GH's conflict event.
  watch: number;
  poll: number;
  // The loop's one client; without it the events sign in for their own.
  github?: GitHub;
  // The head of main's last green run, which tf runs from when run_from is "green" (#1698).
  green?: () => Promise<string | undefined>;
}

// Each pass reruns when an input it reads changes, and once at start to catch what changed while tf was down.
// No list read shows a pull request becoming conflicted (GitHub computes it after main moves), so GH's event does.
export const pullRequestEvents = async (
  cwd: string,
  onVerification: (verification: Verification) => void,
  onError: (error: unknown) => void,
  conflicts: ConflictReactions | undefined,
  closed: ClosedReactions,
  { hub, watch, poll, github: shared, green }: Watches,
  // Runs the machine of the pull request an event names at once; with no number, every open one's.
  onPullRequest: (number?: number) => void,
  // A new comment on an issue or pull request, which the pull request machine keeps instead of reading again (#1387).
  onComment: (comment: gh.IssueComment) => void = () => undefined,
  // Kept up from the events of each pull request's head, own run and checks; without it nothing listens to them (#1402).
  facts?: PullRequestFacts,
) => {
  const github = shared ?? gh.client(await githubToken(onVerification));
  const repo = await githubRepo(cwd);
  const run = (pass: () => Promise<void>) => () => void pass().catch(onError);
  const closedPass = run(closedPullRequests(cwd, github, repo, closed, green));
  const conflictsPass = conflicts ? run(entity(conflictPass(github, repo, conflicts, onError))) : undefined;
  const events = new gh.GH({ github, repo, interval: poll, onError, streams: true });
  const stops: (() => void)[] = [];
  return {
    // Main's inputs changed, its green run among them.
    pull: closedPass,
    start: () => {
      closedPass();
      const machine = ({ data }: { data: { number: number } }) => onPullRequest(data.number);
      // Not `pull_request.conflicted`: its poll reads each open pull request, which costs rate limit on every push to
      // the repo (#1139). The machine reads every pull request's conflicts in one query on each tick instead.
      stops.push(
        events.on('pull_request.opened', machine),
        events.on('pull_request.edited', machine),
        events.on('pull_request.closed', event => {
          addClosed(closedByBranch, event.data);
          machine(event);
        }),
        events.on('pull_request.reviewed', machine),
        events.on('pull_request.checked', machine),
        events.on('issue_comment.created', ({ data }) => {
          onComment(data);
          onPullRequest(data.issue);
        }),
      );
      if (facts) {
        stops.push(
          events.on('pull_request_head', ({ data }) => addHead(facts, data)),
          events.on('pull_request_run', ({ data }) => {
            if (addRun(facts, data) && data.run.status === 'completed') {
              onPullRequest(data.number);
            }
          }),
          events.on('pull_request_check', ({ data }) => {
            if (addCheck(facts, data)) {
              onPullRequest(data.number);
            }
          }),
        );
      }
      stops.push(listen(hub, { endpoints: [gh.recentPullsEndpoint, gh.headEndpoint], watch }, closedPass));
      if (conflictsPass) {
        conflictsPass();
        stops.push(listen(hub, { endpoints: [gh.openPullsEndpoint, gh.headEndpoint], watch }, conflictsPass));
        stops.push(events.on('pull_request.conflicted', conflictsPass));
      }
    },
    stop: () => {
      for (const stop of stops.splice(0)) {
        stop();
      }
      void events.stop();
    },
  };
};

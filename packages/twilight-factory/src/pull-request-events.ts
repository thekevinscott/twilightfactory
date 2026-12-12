import * as gh from 'twilight-gh';
import { type ConflictReactions, conflictPass } from './conflicts.js';
import { entity, listen } from './entity.js';
import { githubRepo } from './github-repo.js';
import { addHead, type PullRequestFacts } from './pull-request-facts.js';
import { mergeStateFiles, onMergeStates } from './merge-states.js';
import { pullRequestFiles } from './pull-request-files.js';
import { githubToken, type Verification } from './token.js';
import { closedBranches, pullMain, sweepWorktrees } from './worktrees.js';

type GitHub = ReturnType<typeof gh.client>;

export interface ClosedReactions {
  onNotice: (text: string) => void;
  // after_pull rebuilt the checkout tf runs from.
  onBuilt: () => void;
}

// Each pass reads the recent pull requests and reacts to what they say now, so a merge made while tf was down counts too.
const closedPullRequests = (cwd: string, github: GitHub, repo: string, { onNotice, onBuilt }: ClosedReactions) => {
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
    const lines = [...pulled.lines, ...(await sweepWorktrees(cwd, closedBranches(recent)))];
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
  // ms between polls of the open pull requests' merge states, which the machines once read on each tick (#3400).
  refresh?: number;
  // The loop's one client; without it the events sign in for their own.
  github?: GitHub;
  // A pull request's copy on disk changed.
  onRecord?: (record: gh.PullRequestRecord) => void;
}

// Each pass reruns when an input it reads changes, and once at start to catch what changed while tf was down.
// No list read shows a pull request becoming conflicted (GitHub computes it after main moves), so GH's event does.
export const pullRequestEvents = async (
  cwd: string,
  onVerification: (verification: Verification) => void,
  onError: (error: unknown) => void,
  conflicts: ConflictReactions | undefined,
  closed: ClosedReactions,
  { hub, watch, poll, refresh, github: shared, onRecord }: Watches,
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
  const closedPass = run(closedPullRequests(cwd, github, repo, closed));
  const conflictsPass = conflicts ? run(entity(conflictPass(github, repo, conflicts, onError))) : undefined;
  const events = new gh.GH({ github, repo, interval: poll, intervals: refresh ? { merge_states: refresh } : {}, onError, streams: true });
  const stops: (() => void)[] = [];
  return {
    // Main's inputs changed.
    pull: closedPass,
    start: () => {
      closedPass();
      const machine = ({ data }: { data: { number: number } }) => onPullRequest(data.number);
      // Not `pull_request.conflicted`: its poll reads each open pull request, which costs rate limit on every push to
      // the repo (#1139). The machine reads every pull request's conflicts from the merge states' copy instead (#3400).
      stops.push(
        events.on('pull_request.opened', machine),
        events.on('pull_request.edited', machine),
        events.on('pull_request.closed', machine),
        events.on('pull_request.reviewed', machine),
        events.on('pull_request.checked', machine),
        events.on('issue_comment.created', ({ data }) => {
          onComment(data);
          onPullRequest(data.issue);
        }),
      );
      const records = pullRequestFiles(github, repo, cwd, { interval: watch, onWritten: onRecord });
      stops.push(records.stop, listen(hub, { endpoints: [gh.openPullsEndpoint], watch }, records.refresh));
      // Every open pull request's machine reads the merge states, so a change runs them all once dirsql has it.
      stops.push(
        onMergeStates(cwd, () => onPullRequest()),
        mergeStateFiles(events, cwd, onError),
      );
      if (facts) {
        stops.push(events.on('pull_request_head', ({ data }) => addHead(facts, data)));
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

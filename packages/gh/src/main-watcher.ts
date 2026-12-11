import { LRUCache } from 'lru-cache';
import type { Found, PollContext } from './events.js';
import { defineWatcher } from './events.js';
import { commitsSince, fixPassed } from './fix.js';
import { githubTimedOut, headSha, isGreen, isRed, listRuns, openRedIssues, picker, type Run, tested } from './runs.js';
import { type CommitStatus, dispatchFailedIn, fixerFiledIn, listStatuses } from './statuses.js';

// What tf's main machine reads, each the current value rather than a change.
export interface MainValues {
  // The newest tested run of tests.yml on main; a job timeout reads as `timed_out`.
  'main.run': Run | null;
  // A day holds at most 24 plain runs, so the last measured run is within the newest 100.
  'main.measured_run': Run | null;
  // The newest red run, whose kind the fix is confirmed with.
  'main.red_run': Run | null;
  // The newest green run, whose duration a run in progress is measured against.
  'main.green_run': Run | null;
  // The newest complete tested run, which a release is cut from.
  'main.completed_run': Run | null;
  'main.head': string;
  'main.red_issues': number[];
  // Whether tf already filed a fixer's issue for the newest completed run's commit, when that run failed (#2464).
  'main.fixer_filed': boolean;
  // Commits from `main.run`'s head to main's, while that run is complete; 0 otherwise.
  'main.commits_since_run': number;
  // While `main.run` failed and main's head moved: whether the head is the latest fix's code and its own run passed.
  'main.fix_passed': boolean;
  // Whether GitHub refused tf's last dispatch of tests on main's head (#1343).
  'main.dispatch_failed': boolean;
  // The statuses of main's head, and of the newest completed run's commit when that run failed, for tf's store (#3396).
  // `null` when GitHub's list failed, so a GO can tell an unread commit from one with no marks.
  'main.statuses': { sha: string; statuses: CommitStatus[] | null }[];
}

// One base...head pair never changes its count, so each pair is compared once.
const compared = new LRUCache<string, number>({ max: 100 });

const once = <T>(load: () => Promise<T>) => {
  let value: Promise<T> | undefined;
  return () => {
    value ??= load();
    return value;
  };
};

// The reads one poll shares: the run listing, main's head, the red issues and each commit's statuses.
const shared = ({ github, repo }: PollContext) => {
  const listing = once(() => listRuns(github, repo).then(listed => picker(listed, githubTimedOut(github, repo))));
  const statuses = new Map<string, Promise<CommitStatus[]>>();
  return {
    pick: (keep: (run: Run) => boolean, title?: string) => listing().then(picked => picked(keep, title)),
    head: once(() => headSha(github, repo)),
    redIssues: once(() => openRedIssues(github, repo)),
    statusesOf: (sha: string) => {
      const known = statuses.get(sha) ?? listStatuses(github, repo, sha);
      statuses.set(sha, known);
      return known;
    },
  };
};

// Reads only the values something listens to, so a caller that needs one input pays for that one alone.
const read = async (context: PollContext, reads: ReturnType<typeof shared>, wanted: (type: string) => boolean): Promise<Partial<MainValues>> => {
  const { github, repo } = context;
  const { pick, head, redIssues, statusesOf } = reads;
  const run = once(() => pick(tested));
  const failedHead = async () => {
    const last = await pick(listed => listed.status === 'completed' && tested(listed));
    return last !== null && isRed(last) ? last.headSha : undefined;
  };
  const commits = async () => {
    const [last, sha] = await Promise.all([run(), head()]);
    if (last === null || last.status !== 'completed') {
      return 0;
    }
    const pair = `${repo}:${last.headSha}...${sha}`;
    const known = compared.get(pair);
    if (known !== undefined) {
      return known;
    }
    const count = await commitsSince(github, repo, last.headSha, sha).catch(() => undefined);
    if (count === undefined) {
      return 1;
    }
    compared.set(pair, count);
    return count;
  };
  const fixed = async () => {
    const [last, sha] = await Promise.all([run(), head()]);
    const moved = last !== null && last.status === 'completed' && last.conclusion !== 'success' && last.headSha !== sha;
    return moved && fixPassed(github, repo, sha);
  };
  const values: { [K in keyof MainValues]: () => Promise<MainValues[K]> } = {
    'main.run': run,
    'main.measured_run': () => pick(tested, '(measured)'),
    'main.red_run': () => pick(isRed),
    'main.green_run': () => pick(isGreen),
    'main.completed_run': () => pick(listed => listed.status === 'completed' && tested(listed)),
    'main.head': head,
    'main.red_issues': redIssues,
    'main.fixer_filed': async () => {
      const sha = await failedHead();
      return sha !== undefined && statusesOf(sha).then(fixerFiledIn, () => false);
    },
    'main.commits_since_run': commits,
    'main.fix_passed': fixed,
    // Only a GO state shows it, which the watcher can't tell, so a failed read shows no flag rather than failing the poll.
    'main.dispatch_failed': async () => statusesOf(await head()).then(dispatchFailedIn, () => false),
    // Only tf's store reads it, so a failed read marks that commit unread rather than failing the poll.
    'main.statuses': async () => {
      const found: (string | undefined)[] = await Promise.all([head(), failedHead()]).catch(() => []);
      const shas = [...new Set(found.filter((sha): sha is string => sha !== undefined && sha !== ''))];
      return Promise.all(
        shas.map(sha =>
          statusesOf(sha).then(
            listed => ({ sha, statuses: listed }),
            () => ({ sha, statuses: null }),
          ),
        ),
      );
    },
  };
  const types = (Object.keys(values) as (keyof MainValues)[]).filter(wanted);
  const found = await Promise.all(types.map(type => values[type]()));
  return Object.fromEntries(types.map((type, index) => [type, found[index]]));
};

// Fires each value when it differs from the one before, and on the first read after its type gains a listener.
// A value can return to an earlier one, so the key counts changes rather than naming the value.
export const mainWatcher = () => {
  const last = new Map<string, string>();
  let changes = 0;
  let previous: ReturnType<typeof shared> | undefined;
  const changed = async (context: PollContext): Promise<Found[]> => {
    for (const type of last.keys()) {
      if (context.since === null || !context.listens(type)) {
        last.delete(type);
      }
    }
    // A catch-up poll reads only the newly listened types, from the last poll's listing and head (#1390).
    const catchUp = context.catchUp === true && previous !== undefined;
    const reads = catchUp && previous ? previous : shared(context);
    const values = await read(context, reads, type => context.listens(type) && !(catchUp && last.has(type)));
    previous = reads;
    return Object.entries(values).flatMap(([type, data]) => {
      const seen = JSON.stringify(data);
      if (last.get(type) === seen) {
        return [];
      }
      last.set(type, seen);
      changes += 1;
      return [{ type, key: `${changes}`, data }];
    });
  };
  return defineWatcher({
    types: [
      'main.run',
      'main.measured_run',
      'main.red_run',
      'main.green_run',
      'main.completed_run',
      'main.head',
      'main.red_issues',
      'main.fixer_filed',
      'main.commits_since_run',
      'main.fix_passed',
      'main.dispatch_failed',
      'main.statuses',
    ],
    webhook: {
      event: ['workflow_run', 'push', 'issues', 'pull_request.opened', 'pull_request.edited', 'pull_request.closed'],
      changes: (_event, context) => changed(context),
    },
    poll: changed,
  });
};

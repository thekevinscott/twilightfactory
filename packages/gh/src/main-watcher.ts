import { LRUCache } from "lru-cache";
import type { Found, PollContext } from "./events.js";
import { defineWatcher } from "./events.js";
import { commitsSince, fixPassed } from "./fix.js";
import { redFixes } from "./open-pull-requests.js";
import { headSha, isGreen, isRed, listRuns, openRedIssues, picker, type Run, tested } from "./runs.js";
import { testsDispatchFailed } from "./statuses.js";

// What tf's main machine reads, each the current value rather than a change.
export interface MainValues {
  // The newest tested run of tests.yml on main; a job timeout reads as `timed_out`.
  "main.run": Run | null;
  // A day holds at most 24 plain runs, so the last measured run is within the newest 100.
  "main.measured_run": Run | null;
  // The newest red run, whose kind the fix is confirmed with.
  "main.red_run": Run | null;
  // The newest green run, whose duration a run in progress is measured against.
  "main.green_run": Run | null;
  "main.head": string;
  "main.red_issues": number[];
  // Commits from `main.run`'s head to main's, while that run is complete; 0 otherwise.
  "main.commits_since_run": number;
  // While `main.run` failed and main's head moved: whether the head is the latest fix's code and its own run passed.
  "main.fix_passed": boolean;
  // Whether GitHub refused tf's last dispatch of tests on main's head (#1343).
  "main.dispatch_failed": boolean;
  // Open pull requests that close a red issue and lack run-ci.
  "main.red_fixes": number[];
}

// One base...head pair never changes its count, so each pair is compared once.
const compared = new LRUCache<string, number>({ max: 100 });

// Reads only the values something listens to, so a caller that needs one input pays for that one alone.
const read = async ({ github, repo, listens }: PollContext): Promise<Partial<MainValues>> => {
  let listing: Promise<ReturnType<typeof picker>> | undefined;
  const pick = (keep: (run: Run) => boolean, title?: string) => {
    listing ??= listRuns(github, repo).then(listed => picker(github, repo, listed));
    return listing.then(picked => picked(keep, title));
  };
  const once = <T>(load: () => Promise<T>) => {
    let value: Promise<T> | undefined;
    return () => {
      value ??= load();
      return value;
    };
  };
  const run = once(() => pick(tested));
  const head = once(() => headSha(github, repo));
  const redIssues = once(() => openRedIssues(github, repo));
  // <FLAG:3> A failed compare counts the moved head as one commit, so fixtures without one keep today's behaviour.
  const commits = async () => {
    const [last, sha] = await Promise.all([run(), head()]);
    if (last === null || last.status !== "completed") { return 0; }
    const pair = `${repo}:${last.headSha}...${sha}`;
    const known = compared.get(pair);
    if (known !== undefined) { return known; }
    const count = await commitsSince(github, repo, last.headSha, sha).catch(() => undefined);
    if (count === undefined) { return 1; }
    compared.set(pair, count);
    return count;
  };
  const fixed = async () => {
    const [last, sha] = await Promise.all([run(), head()]);
    const moved = last !== null && last.status === "completed" && last.conclusion !== "success" && last.headSha !== sha;
    return moved && fixPassed(github, repo, sha);
  };
  const reads: { [K in keyof MainValues]: () => Promise<MainValues[K]> } = {
    "main.run": run,
    "main.measured_run": () => pick(tested, "(measured)"),
    "main.red_run": () => pick(isRed),
    "main.green_run": () => pick(isGreen),
    "main.head": head,
    "main.red_issues": redIssues,
    "main.commits_since_run": commits,
    "main.fix_passed": fixed,
    // Only a GO state shows it, which the watcher can't tell, so a failed read shows no flag rather than failing the poll.
    "main.dispatch_failed": async () => testsDispatchFailed(github, repo, await head()).catch(() => false),
    "main.red_fixes": async () => redFixes(github, repo, await redIssues()),
  };
  const types = (Object.keys(reads) as (keyof MainValues)[]).filter(listens);
  const values = await Promise.all(types.map(type => reads[type]()));
  return Object.fromEntries(types.map((type, index) => [type, values[index]]));
};

// Fires each value when it differs from the one before, and on the first read after its type gains a listener.
// A value can return to an earlier one, so the key counts changes rather than naming the value.
export const mainWatcher = () => {
  const last = new Map<string, string>();
  let changes = 0;
  const changed = async (context: PollContext): Promise<Found[]> => {
    for (const type of last.keys()) {
      if (context.since === null || !context.listens(type)) { last.delete(type); }
    }
    const values = await read(context);
    return Object.entries(values).flatMap(([type, data]) => {
      const seen = JSON.stringify(data);
      if (last.get(type) === seen) { return []; }
      last.set(type, seen);
      changes += 1;
      return [{ type, key: `${changes}`, data }];
    });
  };
  return defineWatcher({
    types: [
      "main.run",
      "main.measured_run",
      "main.red_run",
      "main.green_run",
      "main.head",
      "main.red_issues",
      "main.commits_since_run",
      "main.fix_passed",
      "main.dispatch_failed",
      "main.red_fixes",
    ],
    webhook: {
      event: ["workflow_run", "push", "issues", "pull_request.opened", "pull_request.edited", "pull_request.closed"],
      changes: (_event, context) => changed(context),
    },
    poll: changed,
  });
};

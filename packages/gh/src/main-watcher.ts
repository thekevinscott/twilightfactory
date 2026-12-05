import type { Found, PollContext } from "./events.js";
import { defineWatcher } from "./events.js";
import { headSha, isGreen, isRed, listRuns, openRedIssues, picker, type Run, tested } from "./runs.js";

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
}

// Reads only the values something listens to, so a caller that needs one input pays for that one alone.
const read = async ({ github, repo, listens }: PollContext): Promise<Partial<MainValues>> => {
  let listing: Promise<ReturnType<typeof picker>> | undefined;
  const pick = (keep: (run: Run) => boolean, title?: string) => {
    listing ??= listRuns(github, repo).then(listed => picker(github, repo, listed));
    return listing.then(picked => picked(keep, title));
  };
  const reads: { [K in keyof MainValues]: () => Promise<MainValues[K]> } = {
    "main.run": () => pick(tested),
    "main.measured_run": () => pick(tested, "(measured)"),
    "main.red_run": () => pick(isRed),
    "main.green_run": () => pick(isGreen),
    "main.head": () => headSha(github, repo),
    "main.red_issues": () => openRedIssues(github, repo),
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
    types: ["main.run", "main.measured_run", "main.red_run", "main.green_run", "main.head", "main.red_issues"],
    webhook: { event: ["workflow_run", "push", "issues"], changes: (_event, context) => changed(context) },
    poll: changed,
  });
};

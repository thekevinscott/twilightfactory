import type * as gh from 'twilight-gh';
import type { TrainRow, TrainRunRow } from './train-lineage.js';

// One build in a train's chain, oldest first, ending with the lane's own (#2720).
export interface SystemBuild {
  branch?: string;
  number?: number;
  kind?: string;
  builtAt?: string;
  members: number[];
  result: string;
  run?: { id: number; url: string };
  // How long its run took, once it ended (#2739).
  minutes?: number;
  // The branches built from it: its halves, its rebuild, its held culprit.
  became: string[];
}

export interface SystemLineage {
  origin: string;
  chain: SystemBuild[];
  leftOut: { number: number; why: string }[];
}

const runUrl = (pullUrl: string, id: number) => pullUrl.replace(/\/pull\/\d+$/, `/actions/runs/${id}`);

const ENDED: Record<string, string> = { success: 'passed', failure: 'failed' };

// A build's synced run, when there is one: its link, how it ended and its minutes. `result` is kept for the lane's own.
const ranOn = (runs: TrainRunRow[], sha: string, result: string, own: boolean) => {
  const run = runs.find(each => each.sha === sha);
  if (!run) {
    return { result };
  }
  return {
    result: own || run.conclusion === null ? result : (ENDED[run.conclusion] ?? run.conclusion),
    run: { id: run.id, url: run.url },
    ...(run.minutes === null ? {} : { minutes: run.minutes }),
  };
};

// Where the first build of a chain came from, in one line.
const originOf = (first: TrainRow) => {
  if (first.trigger === 'split' || first.trigger === 'hold') {
    const from = first.parentPullRequest === null ? 'a failed train' : `#${first.parentPullRequest}`;
    return first.parentRun === null ? `split from ${from}` : `split from ${from} (run ${first.parentRun}, failed)`;
  }
  if (first.trigger === 'next') {
    return first.beside === null ? 'started while another train was testing' : `started beside #${first.beside}`;
  }
  if (first.trigger === 'fork') {
    return `fork of #${first.members[0] ?? ''}`;
  }
  return 'started fresh from main';
};

// The lane's build and the ones it came from, read from tf's lineage records; none when tf didn't record the build.
export const lineageOf = (rows: TrainRow[], open: gh.OpenPull, state: string, runs: TrainRunRow[] = []): SystemLineage | undefined => {
  const own = rows.find(({ sha, branch }) => sha === open.headSha && branch === open.head);
  if (!own) {
    return undefined;
  }
  const became = (sha: string) => rows.filter(row => row.parentSha === sha && row.sha !== sha).map(({ branch }) => branch);
  const build = (row: TrainRow, result: string, after?: TrainRow): SystemBuild => ({
    branch: row.branch,
    ...(row.pullRequest === null ? {} : { number: row.pullRequest }),
    kind: row.kind,
    ...(row.builtAt ? { builtAt: row.builtAt } : {}),
    members: row.members,
    ...(after?.parentRun ? { run: { id: after.parentRun, url: runUrl(open.url, after.parentRun) } } : {}),
    ...ranOn(runs, row.sha, result, after === undefined),
    became: became(row.sha),
  });
  const chain: SystemBuild[] = [{ ...build(own, state), number: open.number }];
  let first = own;
  let child = own;
  const seen = new Set([own.sha]);
  while (child.parentSha && !seen.has(child.parentSha)) {
    const { parentSha } = child;
    seen.add(parentSha);
    const result = child.trigger === 'rebuild' ? 'rebuilt' : 'failed';
    const parent = rows.find(row => row.sha === parentSha && row.trigger !== 'hold');
    if (!parent) {
      chain.unshift({
        ...(child.parentPullRequest === null ? {} : { number: child.parentPullRequest }),
        members: [],
        ...(child.parentRun ? { run: { id: child.parentRun, url: runUrl(open.url, child.parentRun) } } : {}),
        ...ranOn(runs, parentSha, result, false),
        became: became(parentSha),
      });
      break;
    }
    chain.unshift(build(parent, result, child));
    if (child.trigger === 'rebuild') {
      first = parent;
    }
    child = parent;
  }
  return {
    origin: originOf(first),
    chain,
    leftOut: own.leftOut.map(({ number, why }) => ({ number, why })),
  };
};

export const laneLineage = (...args: Parameters<typeof lineageOf>): { lineage?: SystemLineage } => {
  const lineage = lineageOf(...args);
  return lineage ? { lineage } : {};
};

// A fix train's left-outs show nowhere on GitHub (#2270), so the lineage records name them (#2720). The regular train's
// body wins for a head both name.
export const leftOutReasons = (trains: gh.OpenPull[], rows: TrainRow[], lastBuild: string[]) =>
  new Map<string, string>([
    ...trains.flatMap(open =>
      rows
        .filter(({ sha, branch }) => sha === open.headSha && branch === open.head)
        .flatMap(row => row.leftOut.map(left => [left.head, `left out of ${open.head}: ${left.why}`] as const)),
    ),
    ...lastBuild.map(head => [head, 'left out of the last build'] as const),
  ]);

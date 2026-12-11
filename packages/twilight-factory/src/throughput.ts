import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isTrainBranch } from 'twilight-gh';
import { type BugDay, type BugIssue, bugDays } from './bug-days.js';
import { inBatches } from './in-batches.js';
import { localDay } from './local-day.js';
import { type Spent, tokens } from './tokens.js';

export type { BugDay, BugIssue } from './bug-days.js';
export { daysAgo, localDay, weekAgo } from './local-day.js';

export interface Merge {
  sha: string;
  at: string;
  pullRequest: number | null;
  issue: number | null;
  lines: number;
}

export interface Day {
  day: string;
  merges: number;
  issues: number;
  lines: number;
  medianGapMinutes: number | null;
  trains: number;
  failed: number;
  splits: number;
  // Trains that passed and landed over those that landed or failed (#3212).
  passRate: number | null;
}

export interface Train {
  at: string;
  branch: string;
  pullRequest: number | null;
  pullRequests: number;
}

export interface Split {
  branch: string;
  pullRequests: number;
  landed: boolean;
}

export interface Failure {
  at: string;
  train: string;
  splits: Split[];
}

const git = async (cwd: string, args: string[]) => (await promisify(execFile)('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })).stdout;

const parse = (chunk: string): Merge & { train: [string, string] | undefined; branch: string; parents: string[] } => {
  const [header = '', ...rest] = chunk.trim().split('\n');
  const [sha = '', at = '', subject = '', parents = ''] = header.split('\t');
  const stat = rest.join(' ');
  const branch = subject.match(/ from \S+\/(?<branch>\S+)$/)?.groups?.branch ?? '';
  const count = (kind: string) => Number(stat.match(new RegExp(`(\\d+) ${kind}`))?.[1] ?? 0);
  return {
    sha,
    at: new Date(at).toISOString(),
    pullRequest: Number(subject.match(/^(?:Merge|Train:|Fix train:) pull request #(?<number>\d+)/)?.groups?.number) || null,
    issue: Number(subject.match(/ from (?:\S+\/)?issue-(?<number>\d+)$/)?.groups?.number) || null,
    lines: count('insertion') + count('deletion'),
    branch,
    train: isTrainBranch(branch) ? (parents.split(' ') as [string, string]) : undefined,
    parents: parents.split(' '),
  };
};

// Issue branches by the commit at their tip, read once: a spawn per rider made a read of 200 trains take seconds (#3327).
const issueBranches = async (cwd: string) => {
  // biome-ignore lint/security/noSecrets: a for-each-ref format, not a secret.
  const format = '--format=%(objectname) %(refname:lstrip=-1)';
  const lines = (await git(cwd, ['for-each-ref', format, 'refs/heads/issue-*', 'refs/remotes/*/issue-*'])).split('\n').filter(Boolean);
  const tips = new Map<string, string[]>();
  for (const line of lines) {
    const [sha = '', name = ''] = line.split(' ');
    tips.set(sha, [...(tips.get(sha) ?? []), name]);
  }
  return tips;
};

const SPLIT = /^split-(?<train>\d+)(?<nth>-\d+)?-(?<letters>[a-z]+)$/;

// A landed half `split-<PR>-ab` says `split-<PR>-a` failed and split, and so did train #<PR> before it (#2580). Trains
// come oldest first, so a failure is dated by its first half to land. Culprits never land, so a half's pull requests
// count only those that landed, and a failure none of whose halves landed is unseen.
const failuresOf = (trains: Train[]) => {
  const failures = new Map<string, Failure & { halves: Map<string, Split> }>();
  for (const { at, branch, pullRequests } of trains) {
    const { groups } = branch.match(SPLIT) ?? {};
    const { train = '', nth = '', letters = '' } = groups ?? {};
    const { length: deepest } = letters;
    for (let depth = deepest; depth > 0; depth -= 1) {
      const parent = letters.slice(0, depth - 1);
      const name = parent ? `split-${train}${nth}-${parent}` : `#${train}`;
      const key = `${train}${nth}-${parent}`;
      const failure = failures.get(key) ?? { at, train: name, splits: [], halves: new Map() };
      const half = `split-${train}${nth}-${letters.slice(0, depth)}`;
      const split = failure.halves.get(half) ?? { branch: half, pullRequests: 0, landed: false };
      split.pullRequests += pullRequests;
      split.landed ||= depth === deepest;
      failure.halves.set(half, split);
      failures.set(key, failure);
    }
  }
  return [...failures.values()]
    .map(({ halves, ...failure }): Failure => Object.assign(failure, { splits: [...halves.values()].toSorted((a, b) => a.branch.localeCompare(b.branch)) }))
    .toSorted((a, b) => a.at.localeCompare(b.at) || a.train.localeCompare(b.train));
};

// Older fix trains merged a rider as `Fix train: pull request #N`, with no branch, so its issue comes from the branch it merged (#3208).
const riderIssue = async (cwd: string, tips: Map<string, string[]>, [base, tip]: string[]) => {
  if (!(base && tip)) {
    return null;
  }
  const subjects = tips.get(tip)?.join('\n') ?? (await git(cwd, ['log', '--format=%s', `${base}..${tip}`]));
  return Number(subjects.match(/(?:^|into )issue-(?<number>\d+)$/m)?.groups?.number) || null;
};

const median = (values: number[]) => {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return Math.round(sorted.length % 2 ? (sorted[middle] as number) : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2);
};

// Read from the merges on origin/main alone, so it needs neither GitHub nor stored state (#1646).
export const throughput = async (cwd: string, since: string, bugIssues: BugIssue[] = [], tokensSince = since) => {
  const from = new Date(`${since}T00:00:00`).toISOString();
  const spending = tokens(cwd, tokensSince);
  // Read beside git; awaited below, so a failing git read must not leave this rejection unhandled.
  spending.catch(() => undefined);
  const range = ['--first-parent', '--merges', 'origin/main'];
  // biome-ignore lint/security/noSecrets: a git log format, not a secret.
  const format = '--format=%x1e%H%x09%cI%x09%s%x09%P';
  const read = async (args: string[]) =>
    (await git(cwd, ['log', '--reverse', '--diff-merges=first-parent', '--shortstat', format, ...args]))
      .split('\x1e')
      .filter(chunk => chunk.trim())
      .map(parse);
  // A train lands its pull requests as merges on its own first-parent line; each counts, at the time the train landed (#1937).
  // Trains' first-parent lines come from a few logs, one per run of trains in landing order, so a rider needs no spawn of
  // its own (#3327). A run's oldest base is older than all its riders, so it stops each log's walk down main.
  const [landed, tips] = await Promise.all([read([`--since=${from}`, ...range]), issueBranches(cwd)]);
  const ranges = landed.flatMap(({ train }) => (train ? [train] : []));
  const size = Math.max(1, Math.ceil(ranges.length / 8));
  const runs: [string, string][][] = [];
  for (let at = 0; at < ranges.length; at += size) {
    runs.push(ranges.slice(at, at + size));
  }
  const every = (await Promise.all(runs.map(run => read(['--first-parent', '--merges', `^${run[0]?.[0]}`, ...run.map(([, tip]) => tip)])))).flat();
  const bySha = new Map(every.map(merge => [merge.sha, merge]));
  const mainLine = new Set(landed.flatMap(({ sha, parents }) => [sha, parents[0] ?? '']));
  // The train's first-parent line down to main, or null when it leaves what the logs read, such as at a commit that is
  // no merge; that train is read on its own, as before.
  const ridersOf = ([base, tip]: [string, string]) => {
    const riders: ReturnType<typeof parse>[] = [];
    for (let at = tip; at !== base && !mainLine.has(at); ) {
      const rider = bySha.get(at);
      if (!rider) {
        return null;
      }
      riders.push(rider);
      at = rider.parents[0] ?? '';
    }
    return riders.reverse();
  };
  const perTrain = await inBatches(landed, async ({ train, branch, parents: _, ...merge }) => {
    const riders = train ? (ridersOf(train) ?? (await read(['--first-parent', '--merges', `${train[0]}..${train[1]}`]))) : [];
    const landedRiders = await Promise.all(
      riders.map(async ({ train: _train, branch: _branch, parents, ...rider }) =>
        Object.assign(rider, { at: merge.at, issue: rider.issue ?? (await riderIssue(cwd, tips, parents)) }),
      ),
    );
    const landedTrain: Train[] = train ? [{ at: merge.at, branch, pullRequest: merge.pullRequest, pullRequests: riders.length }] : [];
    return { merges: landedRiders.length > 0 ? landedRiders : [merge], trains: landedTrain };
  });
  const merges: Merge[] = perTrain.flatMap(each => each.merges);
  const trains: Train[] = perTrain.flatMap(each => each.trains);
  const failures = failuresOf(trains);
  const before = (await git(cwd, ['log', '-1', '--format=%cI', `--until=${from}`, ...range])).trim();
  let previous = before ? Date.parse(before) : undefined;
  const days = new Map<string, Day & { gaps: number[] }>();
  const dayOf = (at: string) => {
    const day = localDay(at);
    const entry = days.get(day) ?? { day, merges: 0, issues: 0, lines: 0, medianGapMinutes: null, trains: 0, failed: 0, splits: 0, passRate: null, gaps: [] };
    days.set(day, entry);
    return entry;
  };
  for (const merge of merges) {
    const entry = dayOf(merge.at);
    entry.merges += 1;
    entry.issues += merge.issue ? 1 : 0;
    entry.lines += merge.lines;
    const at = Date.parse(merge.at);
    if (previous !== undefined) {
      entry.gaps.push((at - previous) / 60_000);
    }
    previous = at;
  }
  for (const train of trains) {
    dayOf(train.at).trains += 1;
  }
  for (const failure of failures) {
    const entry = dayOf(failure.at);
    entry.failed += 1;
    entry.splits += failure.splits.length;
  }
  return {
    days: [...days.values()]
      .toSorted((a, b) => a.day.localeCompare(b.day))
      .map(
        ({ gaps, ...day }): Day =>
          Object.assign(day, {
            medianGapMinutes: median(gaps),
            passRate: day.trains + day.failed > 0 ? Math.round((100 * day.trains) / (day.trains + day.failed)) / 100 : null,
          }),
      ),
    merges,
    trains,
    failures,
    bugs: bugDays(bugIssues, from, merges),
    tokens: await spending,
  };
};

const gap = (minutes: number | null) => {
  if (minutes === null) {
    return '-';
  }
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
};

const aligned = (rows: string[][]) => {
  const widths = rows[0]?.map((_, column) => Math.max(...rows.map(row => (row[column] ?? '').length))) ?? [];
  return rows
    .map(row =>
      row
        .map((cell, column) => cell.padEnd(widths[column] ?? 0))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
};

export const bugsTable = (days: BugDay[]) =>
  aligned([
    ['day', 'bugs filed', 'bugs fixed', 'red filed', 'red fixed'],
    ...days.map(day => [day.day, String(day.bugsFiled), String(day.bugsFixed), String(day.redFiled), String(day.redFixed)]),
  ]);

const SPENT = ['input', 'output', 'cache read', 'cache write'];
const spent = ({ input, output, cacheRead, cacheWrite }: Spent) => [input, output, cacheRead, cacheWrite].map(String);

export const tokensTable = ({ days, agents }: { days: (Spent & { day: string })[]; agents: (Spent & { agent: string })[] }) =>
  [
    aligned([['day', ...SPENT], ...days.map(day => [day.day, ...spent(day)])]),
    aligned([['agent', ...SPENT], ...agents.map(agent => [agent.agent, ...spent(agent)])]),
  ].join('\n\n');

export const throughputTable = (days: Day[]) => {
  const most = Math.max(1, ...days.map(day => day.merges));
  const rows = [
    ['day', 'merges', 'issues', 'lines', 'gap', 'trains', 'failed', 'splits', 'pass', ''],
    ...days.map(day => [
      day.day,
      String(day.merges),
      String(day.issues),
      String(day.lines),
      gap(day.medianGapMinutes),
      String(day.trains),
      String(day.failed),
      String(day.splits),
      day.passRate === null ? '-' : `${Math.round(day.passRate * 100)}%`,
      '#'.repeat(Math.ceil((40 * day.merges) / most)),
    ]),
  ];
  return aligned(rows);
};

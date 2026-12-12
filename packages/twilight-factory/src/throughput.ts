import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isTrainBranch } from 'twilight-gh';
import { agentStarts } from './agent-starts.js';
import { type BugDay, type BugIssue, bugDays } from './bug-days.js';
import { failingByDay, type Spell } from './failing.js';
import { inBatches } from './in-batches.js';
import { byDay, withLeads } from './throughput-days.js';
import { waited } from './throughput-wait.js';
import { type Spent, tokens } from './tokens.js';

export type { BugDay, BugIssue } from './bug-days.js';
export { daysAgo, localDay, weekAgo } from './local-day.js';

export interface Merge {
  sha: string;
  at: string;
  pullRequest: number | null;
  issue: number | null;
  lines: number;
  leadMinutes: number | null;
  waitMinutes: number | null;
}

export interface Day {
  day: string;
  merges: number;
  issues: number;
  lines: number;
  medianGapMinutes: number | null;
  medianLeadMinutes: number | null;
  medianWaitMinutes: number | null;
  // Absent when tf's loop didn't answer with main's tests runs (#3218).
  failingMinutes?: number;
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

const parse = (
  chunk: string,
): Omit<Merge, 'waitMinutes'> & { head: string | undefined; train: [string, string] | undefined; branch: string; parents: string[] } => {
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
    leadMinutes: null,
    head: parents.split(' ')[1],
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

// Read from the merges on origin/main alone, so it needs neither GitHub nor stored state (#1646). `opened` holds when
// each issue opened, from the loop's issue copy.
export const throughput = async (cwd: string, since: string, opened: Record<string, string> = {}, bugIssues: BugIssue[] = [], tokensSince = since) => {
  const from = new Date(`${since}T00:00:00`).toISOString();
  const spending = tokens(cwd, tokensSince);
  // Read beside git; awaited below, so a failing git read must not leave this rejection unhandled.
  spending.catch(() => undefined);
  const starts = agentStarts(cwd, from);
  starts.catch(() => undefined);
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
  const merges: Merge[] = await waited(
    cwd,
    perTrain.flatMap(each => each.merges),
  );
  const trains: Train[] = perTrain.flatMap(each => each.trains);
  withLeads(merges, opened);
  const failures = failuresOf(trains);
  // git's --until is inclusive, so a merge at exactly midnight would also count as the one before the range.
  const before = (await git(cwd, ['log', '-1', '--format=%cI', `--until=${new Date(Date.parse(from) - 1000).toISOString()}`, ...range])).trim();
  return {
    days: byDay(merges, trains, failures, before),
    merges,
    trains,
    failures,
    agents: await starts,
    bugs: bugDays(bugIssues, from, merges),
    tokens: await spending,
  };
};

// Adds each day's minutes of main failing; a day main failed with no merges shows too (#3218).
export const withFailing = (days: Day[], spells: Spell[], since: string, now = Date.now()): Day[] => {
  const failing = failingByDay(spells, since, now);
  const all = new Map(days.map(day => [day.day, day]));
  for (const day of failing.keys()) {
    if (!all.has(day)) {
      all.set(day, {
        day,
        merges: 0,
        issues: 0,
        lines: 0,
        medianGapMinutes: null,
        medianLeadMinutes: null,
        medianWaitMinutes: null,
        trains: 0,
        failed: 0,
        splits: 0,
        passRate: null,
      });
    }
  }
  return [...all.values()].sort((a, b) => a.day.localeCompare(b.day)).map(day => Object.assign(day, { failingMinutes: failing.get(day.day) ?? 0 }));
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
    ['day', 'merges', 'issues', 'lines', 'gap', 'trains', 'failed', 'splits', 'pass', 'lead', 'wait', 'failing', ''],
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
      gap(day.medianLeadMinutes),
      gap(day.medianWaitMinutes),
      day.failingMinutes === undefined || day.failingMinutes === 0 ? '-' : gap(day.failingMinutes),
      '#'.repeat(Math.ceil((40 * day.merges) / most)),
    ]),
  ];
  return aligned(rows);
};

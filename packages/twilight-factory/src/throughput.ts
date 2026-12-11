import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isTrainBranch } from 'twilight-gh';
import { localDay } from './local-day.js';
import { type Spent, tokens } from './tokens.js';

export { daysAgo, localDay, weekAgo } from './local-day.js';

export interface Merge {
  sha: string;
  at: string;
  pullRequest: number | null;
  issue: number | null;
  lines: number;
  waitMinutes: number | null;
}

export interface Day {
  day: string;
  merges: number;
  issues: number;
  lines: number;
  medianGapMinutes: number | null;
  medianWaitMinutes: number | null;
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
    head: parents.split(' ')[1],
    branch,
    train: isTrainBranch(branch) ? (parents.split(' ') as [string, string]) : undefined,
    parents: parents.split(' '),
  };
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
const riderIssue = async (cwd: string, [base, tip]: string[]) => {
  if (!(base && tip)) {
    return null;
  }
  const refs = await git(cwd, ['for-each-ref', `--points-at=${tip}`, '--format=%(refname:lstrip=-1)', 'refs/heads/issue-*', 'refs/remotes/*/issue-*']);
  const subjects = refs.trim() ? refs : await git(cwd, ['log', '--format=%s', `${base}..${tip}`]);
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

// Git has no push times, so a pull request's last push is read as its head commit's time (#3217).
const waited = async (cwd: string, found: (Omit<Merge, 'waitMinutes'> & { head: string | undefined })[]) => {
  const heads = [...new Set(found.flatMap(({ head }) => (head ? [head] : [])))];
  const pushed = new Map(
    heads.length > 0
      ? (await git(cwd, ['show', '-s', '--format=%H %cI', ...heads]))
          .trim()
          .split('\n')
          .map(line => line.split(' ') as [string, string])
      : [],
  );
  return found.map(({ head, ...merge }): Merge => {
    const at = head ? pushed.get(head) : undefined;
    return Object.assign(merge, { waitMinutes: at ? Math.max(0, Math.round((Date.parse(merge.at) - Date.parse(at)) / 60_000)) : null });
  });
};

// Read from the merges on origin/main alone, so it needs neither GitHub nor stored state (#1646).
export const throughput = async (cwd: string, since: string, tokensSince = since) => {
  const from = new Date(`${since}T00:00:00`).toISOString();
  const range = ['--first-parent', '--merges', 'origin/main'];
  // biome-ignore lint/security/noSecrets: a git log format, not a secret.
  const format = '--format=%x1e%H%x09%cI%x09%s%x09%P';
  const read = async (args: string[]) =>
    (await git(cwd, ['log', '--reverse', '--diff-merges=first-parent', '--shortstat', format, ...args]))
      .split('\x1e')
      .filter(chunk => chunk.trim())
      .map(parse);
  // A train lands its pull requests as merges on its own first-parent line; each counts, at the time the train landed (#1937).
  const landed = await read([`--since=${from}`, ...range]);
  const found: Omit<ReturnType<typeof parse>, 'train' | 'branch' | 'parents'>[] = [];
  const trains: Train[] = [];
  for (const { train, branch, parents: _, ...merge } of landed) {
    const riders = train ? await read(['--first-parent', '--merges', `${train[0]}..${train[1]}`]) : [];
    const landedRiders = await Promise.all(
      riders.map(async ({ train: _train, branch: _branch, parents, ...rider }) =>
        Object.assign(rider, { at: merge.at, issue: rider.issue ?? (await riderIssue(cwd, parents)) }),
      ),
    );
    found.push(...(landedRiders.length > 0 ? landedRiders : [merge]));
    if (train) {
      trains.push({ at: merge.at, branch, pullRequest: merge.pullRequest, pullRequests: riders.length });
    }
  }
  const merges = await waited(cwd, found);
  const failures = failuresOf(trains);
  const before = (await git(cwd, ['log', '-1', '--format=%cI', `--until=${from}`, ...range])).trim();
  let previous = before ? Date.parse(before) : undefined;
  const days = new Map<string, Day & { gaps: number[]; waits: (number | null)[] }>();
  const dayOf = (at: string) => {
    const day = localDay(at);
    const entry = days.get(day) ?? {
      day,
      merges: 0,
      issues: 0,
      lines: 0,
      medianGapMinutes: null,
      medianWaitMinutes: null,
      trains: 0,
      failed: 0,
      splits: 0,
      passRate: null,
      gaps: [],
      waits: [],
    };
    days.set(day, entry);
    return entry;
  };
  for (const merge of merges) {
    const entry = dayOf(merge.at);
    entry.merges += 1;
    entry.issues += merge.issue ? 1 : 0;
    entry.lines += merge.lines;
    entry.waits.push(merge.waitMinutes);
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
        ({ gaps, waits, ...day }): Day =>
          Object.assign(day, {
            medianGapMinutes: median(gaps),
            medianWaitMinutes: median(waits.filter(wait => wait !== null)),
            passRate: day.trains + day.failed > 0 ? Math.round((100 * day.trains) / (day.trains + day.failed)) / 100 : null,
          }),
      ),
    merges,
    trains,
    failures,
    tokens: await tokens(cwd, tokensSince),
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
    ['day', 'merges', 'issues', 'lines', 'gap', 'wait', 'trains', 'failed', 'splits', 'pass', ''],
    ...days.map(day => [
      day.day,
      String(day.merges),
      String(day.issues),
      String(day.lines),
      gap(day.medianGapMinutes),
      gap(day.medianWaitMinutes),
      String(day.trains),
      String(day.failed),
      String(day.splits),
      day.passRate === null ? '-' : `${Math.round(day.passRate * 100)}%`,
      '#'.repeat(Math.ceil((40 * day.merges) / most)),
    ]),
  ];
  return aligned(rows);
};

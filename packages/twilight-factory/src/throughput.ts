import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isTrainBranch } from 'twilight-gh';
import { inBatches } from './in-batches.js';
import { localDay } from './local-day.js';
import { type Spent, tokens } from './tokens.js';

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
}

const git = async (cwd: string, args: string[]) => (await promisify(execFile)('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })).stdout;

const parse = (chunk: string): Merge & { train: [string, string] | undefined; parents: string[] } => {
  const [header = '', ...rest] = chunk.trim().split('\n');
  const [sha = '', at = '', subject = '', parents = ''] = header.split('\t');
  const stat = rest.join(' ');
  const count = (kind: string) => Number(stat.match(new RegExp(`(\\d+) ${kind}`))?.[1] ?? 0);
  return {
    sha,
    at: new Date(at).toISOString(),
    pullRequest: Number(subject.match(/^(?:Merge|Train:|Fix train:) pull request #(?<number>\d+)/)?.groups?.number) || null,
    issue: Number(subject.match(/ from (?:\S+\/)?issue-(?<number>\d+)$/)?.groups?.number) || null,
    lines: count('insertion') + count('deletion'),
    train: isTrainBranch(subject.match(/ from \S+\/(?<branch>\S+)$/)?.groups?.branch ?? '') ? (parents.split(' ') as [string, string]) : undefined,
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
export const throughput = async (cwd: string, since: string, tokensSince = since) => {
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
  const trains = landed.flatMap(({ train }) => (train ? [train] : []));
  const size = Math.max(1, Math.ceil(trains.length / 8));
  const runs: [string, string][][] = [];
  for (let at = 0; at < trains.length; at += size) {
    runs.push(trains.slice(at, at + size));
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
  const perTrain = await inBatches(landed, async ({ train, parents: _, ...merge }) => {
    const riders = train ? (ridersOf(train) ?? (await read(['--first-parent', '--merges', `${train[0]}..${train[1]}`]))) : [];
    const landedRiders = await Promise.all(
      riders.map(async ({ train: _train, parents, ...rider }) =>
        Object.assign(rider, { at: merge.at, issue: rider.issue ?? (await riderIssue(cwd, tips, parents)) }),
      ),
    );
    return landedRiders.length > 0 ? landedRiders : [merge];
  });
  const merges: Merge[] = perTrain.flat();
  const before = (await git(cwd, ['log', '-1', '--format=%cI', `--until=${from}`, ...range])).trim();
  let previous = before ? Date.parse(before) : undefined;
  const days = new Map<string, Day & { gaps: number[] }>();
  for (const merge of merges) {
    const day = localDay(merge.at);
    const entry = days.get(day) ?? { day, merges: 0, issues: 0, lines: 0, medianGapMinutes: null, gaps: [] };
    entry.merges += 1;
    entry.issues += merge.issue ? 1 : 0;
    entry.lines += merge.lines;
    const at = Date.parse(merge.at);
    if (previous !== undefined) {
      entry.gaps.push((at - previous) / 60_000);
    }
    previous = at;
    days.set(day, entry);
  }
  return {
    days: [...days.values()].map(({ gaps, ...day }): Day => Object.assign(day, { medianGapMinutes: median(gaps) })),
    merges,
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
    ['day', 'merges', 'issues', 'lines', 'gap', ''],
    ...days.map(day => [
      day.day,
      String(day.merges),
      String(day.issues),
      String(day.lines),
      gap(day.medianGapMinutes),
      '#'.repeat(Math.ceil((40 * day.merges) / most)),
    ]),
  ];
  return aligned(rows);
};

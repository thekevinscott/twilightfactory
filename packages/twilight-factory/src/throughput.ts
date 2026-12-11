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
}

export interface Day {
  day: string;
  merges: number;
  issues: number;
  lines: number;
  medianGapMinutes: number | null;
}

// An issue labeled `bug`, or tf's own `red` one for a failing main, from tf's local copy of the issues (#3211).
export interface BugIssue {
  number: number;
  kind: 'bug' | 'red';
  createdAt: string | null;
}

export interface BugDay {
  day: string;
  bugsFiled: number;
  bugsFixed: number;
  redFiled: number;
  redFixed: number;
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

// Read from the merges on origin/main alone, so it needs neither GitHub nor stored state (#1646).
export const throughput = async (cwd: string, since: string, bugIssues: BugIssue[] = [], tokensSince = since) => {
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
  const merges: Merge[] = [];
  for (const { train, parents: _, ...merge } of landed) {
    const riders = train ? await read(['--first-parent', '--merges', `${train[0]}..${train[1]}`]) : [];
    const landedRiders = await Promise.all(
      riders.map(async ({ train: _train, parents, ...rider }) =>
        Object.assign(rider, { at: merge.at, issue: rider.issue ?? (await riderIssue(cwd, parents)) }),
      ),
    );
    merges.push(...(landedRiders.length > 0 ? landedRiders : [merge]));
  }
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
    bugs: bugDays(bugIssues, from, merges),
    tokens: await tokens(cwd, tokensSince),
  };
};

// Bugs and red issues count apart: filed on the day each was opened, fixed on the day a merge from its issue branch landed.
const bugDays = (issues: BugIssue[], from: string, merges: Merge[]) => {
  const kinds = new Map(issues.map(({ number, kind }) => [number, kind]));
  const filed = issues.flatMap(({ kind, createdAt }) => {
    const at = createdAt ? new Date(createdAt).toISOString() : '';
    return at >= from ? [[localDay(at), kind === 'red' ? 'redFiled' : 'bugsFiled'] as const] : [];
  });
  const fixed = new Map(
    merges.flatMap(({ issue, at }) => {
      const kind = kinds.get(issue ?? 0);
      return kind ? [[`${localDay(at)} ${issue}`, [localDay(at), kind === 'red' ? 'redFixed' : 'bugsFixed'] as const] as const] : [];
    }),
  );
  const days = new Map<string, BugDay>();
  for (const [day, field] of [...filed, ...fixed.values()]) {
    const entry = days.get(day) ?? { day, bugsFiled: 0, bugsFixed: 0, redFiled: 0, redFixed: 0 };
    entry[field] += 1;
    days.set(day, entry);
  }
  return [...days.values()].toSorted((a, b) => a.day.localeCompare(b.day));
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

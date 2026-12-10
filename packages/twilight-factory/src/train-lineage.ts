import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { database, SETTINGS_DIR } from './dirsql.js';

// One file per train build, written once after its push, so the system tab can say where a train came from (#2720).
// Kevin allowed this stored state for lineage only: no machine and no tick decision reads it. Outcomes are not stored.
export const TRAINS_DIR = path.join(SETTINGS_DIR, 'trains');

export type TrainKind = 'regular' | 'next' | 'split' | 'fork' | 'culprit';
export type TrainTrigger = 'build' | 'next' | 'split' | 'rebuild' | 'fork' | 'hold';

export interface Origin {
  kind: TrainKind;
  trigger: TrainTrigger;
  // The failed head a split or hold came from, or the build a rebuild replaced.
  parentSha?: string;
  parentRun?: number;
  parentPullRequest?: number;
  // The train pull request a second train started beside (#2217).
  beside?: number;
}

export interface Member {
  pull_request: number;
  head: string;
}

export interface Build {
  sha: string;
  base: string | null;
  members: Member[];
  leftOut: Member[];
}

export const kindOf = (branch: string): TrainKind => {
  if (branch === 'train') {
    return 'regular';
  }
  if (/^train-\d+$/.test(branch)) {
    return 'next';
  }
  if (branch.startsWith('fork-')) {
    return 'fork';
  }
  return branch.startsWith('culprit-') ? 'culprit' : 'split';
};

// A hold reuses the failed head's sha, so its file also names its branch.
const fileOf = (cwd: string, sha: string, branch: string, trigger: TrainTrigger) =>
  path.join(cwd, TRAINS_DIR, trigger === 'hold' ? `${sha}.${branch}.json` : `${sha}.json`);

// Never fails the tick: a lost record costs only the lineage line.
export const recordTrain = (cwd: string, branch: string, pullRequest: number | null, origin: Origin, build: Build) => {
  try {
    const file = fileOf(cwd, build.sha, branch, origin.trigger);
    if (existsSync(file)) {
      return;
    }
    const record = {
      sha: build.sha,
      branch,
      pull_request: pullRequest,
      kind: origin.kind,
      trigger: origin.trigger,
      parent_sha: origin.parentSha ?? null,
      parent_run: origin.parentRun ?? null,
      parent_pull_request: origin.parentPullRequest ?? null,
      beside: origin.beside ?? null,
      base: build.base,
      built_at: new Date().toISOString(),
      members: build.members,
      left_out: build.leftOut.map(member => ({ ...member, why: 'conflict' })),
      reconstructed: false,
    };
    mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}`;
    writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`);
    renameSync(temp, file);
  } catch {
    // Lineage is for people; the train goes on without it.
  }
};

export interface TrainRow {
  sha: string;
  branch: string;
  pullRequest: number | null;
  kind: TrainKind;
  trigger: TrainTrigger;
  parentSha: string | null;
  parentRun: number | null;
  parentPullRequest: number | null;
  beside: number | null;
  builtAt: string | null;
  members: number[];
  leftOut: { number: number; head: string; why: string }[];
}

const numberOr = (value: unknown) => (typeof value === 'number' ? value : null);
const textOr = (value: unknown) => (typeof value === 'string' ? value : null);

// Every recorded build, keyed by sha and branch, read through dirsql.
export const trainRows = async (cwd: string): Promise<TrainRow[]> => {
  const db = database(cwd);
  await db.ready;
  const [trains, members, leftOut] = await Promise.all([
    db.query('SELECT sha, branch, pull_request, kind, trigger, parent_sha, parent_run, parent_pull_request, beside, built_at FROM trains'),
    db.query('SELECT sha, branch, pull_request FROM train_members ORDER BY pull_request'),
    db.query('SELECT sha, branch, pull_request, head, why FROM train_left_out ORDER BY pull_request'),
  ]);
  const key = (row: Record<string, unknown>) => `${row.sha} ${row.branch}`;
  return trains.map(row => ({
    sha: String(row.sha),
    branch: String(row.branch),
    pullRequest: numberOr(row.pull_request),
    kind: String(row.kind) as TrainKind,
    trigger: String(row.trigger) as TrainTrigger,
    parentSha: textOr(row.parent_sha),
    parentRun: numberOr(row.parent_run),
    parentPullRequest: numberOr(row.parent_pull_request),
    beside: numberOr(row.beside),
    builtAt: textOr(row.built_at),
    members: members.filter(member => key(member) === key(row)).map(member => Number(member.pull_request)),
    leftOut: leftOut
      .filter(left => key(left) === key(row))
      .map(left => ({ number: Number(left.pull_request), head: String(left.head), why: String(left.why) })),
  }));
};

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as gh from 'twilight-gh';
import { database } from './dirsql.js';
import { localDay } from './local-day.js';

// A train failure is a flake when every pull request on it later landed on main with the head it failed at: its tests
// passed again with nothing changed (#3216). Its runs and failing tests come from tf's copy of every run (#3335).

export interface FlakeDay {
  day: string;
  failures: number;
}

export interface FlakyTest {
  test: string;
  failures: number;
}

export interface Flakes {
  days: FlakeDay[];
  tests: FlakyTest[];
}

const RIDER = /^(?:Train|Fix train): pull request #\d+/;
// More merges than any train holds; the walk stops at the first commit that isn't one.
const MOST_RIDERS = 200;

const git = async (cwd: string, args: string[]) => (await promisify(execFile)('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })).stdout;

// Each pull request head merged on main, as the second parent of its train's merge or its own.
const landedHeads = async (cwd: string) =>
  new Set(
    (await git(cwd, ['log', '--merges', '--format=%P', 'origin/main']))
      .split('\n')
      .map(line => line.split(' ')[1])
      .filter((head): head is string => Boolean(head)),
  );

// tf builds every train in this checkout, so a failed train's head is here even once its branch is gone.
const riderHeads = async (cwd: string, sha: string): Promise<string[]> => {
  // biome-ignore lint/security/noSecrets: a git log format, not a secret.
  const lines = await git(cwd, ['log', '--first-parent', `-n${MOST_RIDERS}`, '--format=%s%x09%P', sha]).catch(() => '');
  const heads: string[] = [];
  for (const line of lines.split('\n')) {
    const [subject = '', parents = ''] = line.split('\t');
    const [, head] = parents.split(' ');
    if (!(RIDER.test(subject) && head)) {
      break;
    }
    heads.push(head);
  }
  return heads;
};

const none: Flakes = { days: [], tests: [] };

interface FailedRun {
  id: number;
  branch: string | null;
  sha: string | null;
  created: string | null;
}

// Failed train runs since `from`, oldest first. A feeder's own run of the workflow skips every job, so its branch leaves it out.
const failedTrainRuns = async (cwd: string, from: number) => {
  const db = database(cwd);
  await db.ready;
  const rows = (await db.query(
    "SELECT id, branch, sha, created FROM runs WHERE workflow = ? AND status = 'completed' AND conclusion IN ('failure', 'timed_out') ORDER BY created",
    [gh.TRAIN_WORKFLOW],
  )) as unknown as FailedRun[];
  return rows.filter(row => gh.isTrainBranch(row.branch ?? '') && row.sha && Date.parse(row.created ?? '') >= from);
};

const failingTests = async (cwd: string, run: number) =>
  new Set(
    ((await database(cwd).query('SELECT test FROM run_failures WHERE run = ?', [run])) as { test: string | null }[]).flatMap(row =>
      row.test ? [row.test] : [],
    ),
  );

// Without synced runs, or with the store out of reach, there are no flakes.
export const flakes = async (cwd: string, since: string): Promise<Flakes> => {
  try {
    const failed = await failedTrainRuns(cwd, new Date(`${since}T00:00:00`).getTime());
    const landed = await landedHeads(cwd);
    const days = new Map<string, number>();
    const tests = new Map<string, number>();
    for (const run of failed) {
      const heads = await riderHeads(cwd, run.sha ?? '');
      if (heads.length === 0 || heads.some(head => !landed.has(head))) {
        continue;
      }
      const day = localDay(run.created ?? '');
      days.set(day, (days.get(day) ?? 0) + 1);
      const failing = await failingTests(cwd, run.id);
      for (const test of failing) {
        tests.set(test, (tests.get(test) ?? 0) + 1);
      }
    }
    return {
      days: [...days].map(([day, failures]) => ({ day, failures })),
      tests: [...tests].map(([test, failures]) => ({ test, failures })).sort((a, b) => b.failures - a.failures || a.test.localeCompare(b.test)),
    };
  } catch {
    return none;
  }
};

export const flakesTable = ({ tests }: Flakes) => {
  if (tests.length === 0) {
    return '';
  }
  const rows = [['flaky test', 'failures'], ...tests.map(({ test, failures }) => [test, String(failures)])];
  const width = Math.max(...rows.map(([test = '']) => test.length));
  return rows.map(([test = '', failures = '']) => `${test.padEnd(width)}  ${failures}`).join('\n');
};

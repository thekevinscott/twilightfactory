import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as gh from 'twilight-gh';
import { githubRepo } from './github-repo.js';
import { storedJobLogs } from './job-logs.js';
import { localDay } from './local-day.js';
import { githubToken } from './token.js';

// A train failure is a flake when every pull request on it later landed on main with the head it failed at: its tests
// passed again with nothing changed (#3216).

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

// A report never starts a sign-in.
const noSignIn = () => {
  throw new Error('no GitHub token');
};

// Without a GitHub token, or with GitHub out of reach, there are no runs to read, so no flakes.
export const flakes = async (cwd: string, since: string): Promise<Flakes> => {
  const token = await githubToken(noSignIn).catch(() => '');
  if (!token) {
    return none;
  }
  try {
    const github = gh.client(token);
    const repo = await githubRepo(cwd);
    const from = new Date(`${since}T00:00:00`).getTime();
    const failed = (await gh.listFinishedTrainRuns(github, repo)).filter(run => gh.isRed(run) && Date.parse(run.createdAt) >= from);
    const landed = await landedHeads(cwd);
    const days = new Map<string, number>();
    const tests = new Map<string, number>();
    const oldestFirst = failed.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const run of oldestFirst) {
      const heads = await riderHeads(cwd, run.headSha);
      if (heads.length === 0 || heads.some(head => !landed.has(head))) {
        continue;
      }
      const day = localDay(run.createdAt);
      days.set(day, (days.get(day) ?? 0) + 1);
      const jobs = await gh.runJobDetails(github, repo, run.id, storedJobLogs(cwd, github, repo)).catch(() => []);
      const failing = new Set(jobs.flatMap(job => (job.failures ?? []).map(failure => failure.test)));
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

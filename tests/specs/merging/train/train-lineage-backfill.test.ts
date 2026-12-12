/**
 * Trains tf built before it recorded lineage, or while it was down, get their lineage back from the synced Actions runs
 * and git, marked as reconstructed, and each build in a lane's chain shows its run's result and minutes (#2739, a
 * follow-up to #2720 once the synced runs of #2688 landed). Driven through `tf run` against a local origin and fixture
 * GitHub (#2370), with the tables read by dirsql's own CLI and the lane by the review site's `/api`.
 */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { appendFileSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, onTestFinished, test } from 'vitest';
import { branchHead, buildBranch, feeder, git, github, repos, runLoop, trainRun } from './train-loop.ts';

const DIRSQL = fileURLToPath(new URL('../../../../packages/twilight-factory/node_modules/.bin/dirsql', import.meta.url));

// Rows of `sql` over the checkout's tf folder, or none while the folder or its schema link is not there yet. dirsql's
// CLI anchors globs at a linked config's target, so it reads a copy of tf's link.
const query = async (cwd: string, sql: string): Promise<unknown[]> => {
  const config = path.join(cwd, '.twilightfactory/spec.dirsql.toml');
  try {
    copyFileSync(path.join(cwd, '.twilightfactory/dirsql.toml'), config);
    const { stdout } = await promisify(execFile)(DIRSQL, [sql, '-c', config], { cwd, encoding: 'utf8' });
    return JSON.parse(stdout);
  } catch {
    return [];
  }
};

// The review site for the checkout, which answers /api from the running loop.
const serve = (cwd: string, env: NodeJS.ProcessEnv) => {
  appendFileSync(path.join(cwd, '.twilightfactory.toml'), '\n[review.server]\nport = 0\n');
  const child: ChildProcess = spawn(cli[0], [...cli.slice(1), 'review-server'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  onTestFinished(() => {
    child.kill('SIGKILL');
  });
  return new Promise<string>((resolve, reject) => {
    let out = '';
    child.stdout?.on('data', chunk => {
      out += String(chunk);
      if (out.includes('\n')) {
        resolve(out.split('\n')[0] ?? '');
      }
    });
    child.on('exit', code => reject(new Error(`review-server exited ${code} before printing a URL`)));
  });
};

interface Lane {
  branch: string;
  lineage?: { chain?: { number?: number; result?: string; minutes?: number }[] };
}

const lanes = async (url: string): Promise<Lane[]> => {
  try {
    const answer = await fetch(new URL('api/system', url));
    return answer.ok ? ((await answer.json()) as { lanes: Lane[] }).lanes : [];
  } catch {
    return [];
  }
};

// A train-tests run as GitHub lists it among all of the repository's runs, on `branch` for pull request `pull`.
const listedRun = (id: number, sha: string, branch: string, pull: number, conclusion: string | null, status = 'completed') => ({
  ...trainRun(id, sha, conclusion, status),
  name: 'Train tests',
  event: 'pull_request',
  head_branch: branch,
  run_attempt: 1,
  pull_requests: [{ number: pull }],
});

/** Older trains get lineage from the synced runs and git, since tf wrote no record when it built them (#2739). */
describe.skip('Under merge = train, trains built before lineage was recorded are reconstructed', () => {
  /**
   * A landed train and a split half of a failed one, both gone from origin, are rebuilt from their runs: the train's
   * pull request and members from its run and its merge commits, the half's parent from the failed run on #40.
   */
  test('Runs 800 on train and 901 on split-40-a give reconstructed records with their members and the split from #40 after run 900', async () => {
    const { origin, author, checkout, heads } = repos([12, 15]);
    const landed = buildBranch(author, 'train', [12, 15], heads);
    const half = buildBranch(author, 'split-40-a', [12], heads);
    git(checkout, 'fetch', '-q', 'origin');
    git(origin, 'branch', '-D', 'train', 'split-40-a');
    const failed = 'f'.repeat(40);
    const fixture = github([]);
    fixture.write('actions/runs.json', {
      total_count: 3,
      workflow_runs: [
        listedRun(901, half, 'split-40-a', 41, 'success'),
        listedRun(900, failed, 'train', 40, 'failure'),
        listedRun(800, landed, 'train', 39, 'success'),
      ],
    });
    await runLoop(checkout, fixture.dir);
    await expect
      .poll(
        () =>
          query(
            checkout,
            'SELECT sha, branch, pull_request, kind, trigger, parent_sha, parent_run, parent_pull_request FROM trains WHERE reconstructed = 1 ORDER BY branch',
          ),
        { timeout: 40_000, interval: 500 },
      )
      .toEqual([
        { sha: half, branch: 'split-40-a', pull_request: 41, kind: 'split', trigger: 'split', parent_sha: failed, parent_run: 900, parent_pull_request: 40 },
        { sha: landed, branch: 'train', pull_request: 39, kind: 'regular', trigger: 'build', parent_sha: null, parent_run: null, parent_pull_request: null },
      ]);
    expect(await query(checkout, 'SELECT branch, pull_request, head FROM train_members ORDER BY branch, pull_request')).toEqual([
      { branch: 'split-40-a', pull_request: 12, head: heads[12] },
      { branch: 'train', pull_request: 12, head: heads[12] },
      { branch: 'train', pull_request: 15, head: heads[15] },
    ]);
  }, 90_000);
});

/** Each build in a lane's chain shows how its run ended and how many minutes it took (#2739). */
describe.skip("The system tab shows each chained build's run", () => {
  /** #40's failed build ran for ten minutes before it split; split-40-a's own run is still going, so it has no minutes yet. */
  test("The chain of split-40-a shows #40's run 900 as failed after 10 minutes", async () => {
    const { origin, author, checkout, heads } = repos([12, 15]);
    const train = buildBranch(author, 'train', [12, 15], heads);
    const feeders = [feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? '')];
    const fixture = github([...feeders, { number: 40, ref: 'train', sha: train, autoMerge: true }]);
    fixture.runs(train, trainRun(900, train, 'failure'));
    fixture.write('actions/runs.json', { total_count: 1, workflow_runs: [listedRun(900, train, 'train', 40, 'failure')] });
    const loop = await runLoop(checkout, fixture.dir);
    await expect.poll(() => branchHead(origin, 'split-40-a'), { timeout: 40_000 }).not.toBe('');
    const half = branchHead(origin, 'split-40-a');
    fixture.runs(half, trainRun(901, half, null, 'in_progress'));
    fixture.listPulls([...feeders, { number: 41, ref: 'split-40-a', sha: half, autoMerge: true }]);
    const url = await serve(checkout, loop.env);
    const chain = async () => (await lanes(url)).find(({ branch }) => branch === 'split-40-a')?.lineage?.chain;
    await expect
      .poll(async () => (await chain())?.map(({ number, result, minutes }) => ({ number, result, minutes })), { timeout: 40_000, interval: 500 })
      .toEqual([
        { number: 40, result: 'failed', minutes: 10 },
        { number: 41, result: 'testing', minutes: undefined },
      ]);
  }, 120_000);
});

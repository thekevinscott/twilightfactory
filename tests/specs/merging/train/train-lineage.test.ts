/**
 * tf records each train it builds, once, under the checkout's `.twilightfactory/trains/`, so anyone can see where a
 * train came from and why it holds its pull requests without asking (#2720). Kevin: "I should be able to click onto a
 * train and see its lineage." dirsql reads the records as the trains, train_members and train_left_out tables, and the
 * system tab's lane for each train carries the line on where it came from. Driven through `tf run` against a local
 * origin and fixture GitHub (#2370), with the tables read by dirsql's own CLI and the lane by the review site's `/api`.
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
  lineage?: { origin?: string; chain?: { branch?: string; number?: number; result?: string }[] };
}

const lanes = async (url: string): Promise<Lane[]> => {
  try {
    const answer = await fetch(new URL('api/system', url));
    return answer.ok ? ((await answer.json()) as { lanes: Lane[] }).lanes : [];
  } catch {
    return [];
  }
};

/** What tf records about each train at the moment it pushes it (#2720). */
describe.skip('Under merge = train, each train build is recorded with where it came from', () => {
  /**
   * The halves of a failed train name the head that failed, its run and its pull request, which nothing in git or on
   * GitHub ties them to once the failed branch is gone.
   */
  test('The halves of failed train #40 are recorded as splits of its head, with run 900 and their own members', async () => {
    const { author, checkout, heads } = repos([12, 15]);
    const train = buildBranch(author, 'train', [12, 15], heads);
    const fixture = github([feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? ''), { number: 40, ref: 'train', sha: train, autoMerge: true }]);
    fixture.runs(train, trainRun(900, train, 'failure'));
    await runLoop(checkout, fixture.dir);
    await expect
      .poll(
        () => query(checkout, 'SELECT DISTINCT branch, kind, trigger, parent_sha, parent_run, parent_pull_request, reconstructed FROM trains ORDER BY branch'),
        {
          timeout: 40_000,
          interval: 500,
        },
      )
      .toEqual([
        { branch: 'split-40-a', kind: 'split', trigger: 'split', parent_sha: train, parent_run: 900, parent_pull_request: 40, reconstructed: 0 },
        { branch: 'split-40-b', kind: 'split', trigger: 'split', parent_sha: train, parent_run: 900, parent_pull_request: 40, reconstructed: 0 },
      ]);
    expect(
      await query(checkout, 'SELECT DISTINCT t.branch, m.pull_request, m.head FROM train_members m JOIN trains t ON t.sha = m.sha ORDER BY t.branch'),
    ).toEqual([
      { branch: 'split-40-a', pull_request: 12, head: heads[12] },
      { branch: 'split-40-b', pull_request: 15, head: heads[15] },
    ]);
  }, 90_000);

  /**
   * A second train, started for pull requests that waited over 30 minutes behind one in flight (#2618), names the train
   * it started beside. The motivating train-fix-2682 was one, and nothing showed it.
   */
  test('train-2, started while train #40 tests, is recorded as started beside #40 with the pull requests that waited', async () => {
    process.env.GIT_COMMITTER_DATE = new Date(Date.now() - 60 * 60_000).toISOString();
    const made = (() => {
      try {
        return repos([12, 13, 14]);
      } finally {
        delete process.env.GIT_COMMITTER_DATE;
      }
    })();
    const { author, checkout, heads } = made;
    const train = buildBranch(author, 'train', [12], heads);
    const fixture = github([...[12, 13, 14].map(number => feeder(number, heads[number] ?? '')), { number: 40, ref: 'train', sha: train, autoMerge: true }]);
    fixture.runs(train, trainRun(9, train, null, 'in_progress'));
    await runLoop(checkout, fixture.dir);
    await expect
      .poll(() => query(checkout, 'SELECT DISTINCT branch, kind, trigger, beside, parent_sha FROM trains'), { timeout: 40_000, interval: 500 })
      .toEqual([{ branch: 'train-2', kind: 'next', trigger: 'next', beside: 40, parent_sha: null }]);
    expect(await query(checkout, 'SELECT DISTINCT pull_request FROM train_members ORDER BY pull_request')).toEqual([
      { pull_request: 13 },
      { pull_request: 14 },
    ]);
  }, 90_000);

  /** A pull request the build couldn't merge is recorded as left out, with why, which a later build would overwrite on GitHub. */
  test('A regular train that leaves #12 out for a conflict records it as left out: conflict', async () => {
    const { author, checkout, heads } = repos([12, 15]);
    git(author, 'checkout', '-q', 'main');
    appendFileSync(path.join(author, 'pull-12.txt'), 'from main\n');
    git(author, 'add', 'pull-12.txt');
    git(author, 'commit', '-q', '-m', 'from main');
    git(author, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
    const fixture = github([feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? '')]);
    fixture.mainHead(git(author, 'rev-parse', 'HEAD'));
    await runLoop(checkout, fixture.dir);
    await expect
      .poll(() => query(checkout, 'SELECT DISTINCT branch, kind, trigger FROM trains'), { timeout: 40_000, interval: 500 })
      .toEqual([{ branch: 'train', kind: 'regular', trigger: 'build' }]);
    expect(await query(checkout, 'SELECT DISTINCT pull_request, head, why FROM train_left_out')).toEqual([
      { pull_request: 12, head: heads[12], why: 'conflict' },
    ]);
    expect(await query(checkout, 'SELECT DISTINCT pull_request FROM train_members')).toEqual([{ pull_request: 15 }]);
  }, 90_000);
});

/** The system tab shows each train's lineage, so Kevin can click a train and see where it came from (#2720). */
describe.skip('The system tab shows where each train came from', () => {
  /** A split half's lane says which train it was split from and which run failed, and its chain starts at that train. */
  test("The lane of split-40-a says it was split from #40 after run 900 failed, and its chain shows #40's failed build", async () => {
    const { origin, author, checkout, heads } = repos([12, 15]);
    const train = buildBranch(author, 'train', [12, 15], heads);
    const feeders = [feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? '')];
    const fixture = github([...feeders, { number: 40, ref: 'train', sha: train, autoMerge: true }]);
    fixture.runs(train, trainRun(900, train, 'failure'));
    const loop = await runLoop(checkout, fixture.dir);
    await expect.poll(() => branchHead(origin, 'split-40-a'), { timeout: 40_000 }).not.toBe('');
    const half = branchHead(origin, 'split-40-a');
    fixture.runs(half, trainRun(901, half, null, 'in_progress'));
    fixture.listPulls([...feeders, { number: 41, ref: 'split-40-a', sha: half, autoMerge: true }]);
    const url = await serve(checkout, loop.env);
    const lineage = async () => (await lanes(url)).find(({ branch }) => branch === 'split-40-a')?.lineage;
    await expect.poll(async () => (await lineage())?.origin, { timeout: 40_000, interval: 500 }).toBe('split from #40 (run 900, failed)');
    expect((await lineage())?.chain?.map(({ number, result }) => ({ number, result }))).toEqual([
      { number: 40, result: 'failed' },
      { number: 41, result: 'testing' },
    ]);
  }, 120_000);
});

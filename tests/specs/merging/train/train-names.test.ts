/**
 * Each kind of train gets a branch and a pull request title that say what it is (#2580). Before, every train but the
 * regular one was `train-fix-<N>`, so a name with "fix" in it showed on the system tab when nothing had failed. Driven
 * through `tf run` and `tf fork` against a local origin and fixture GitHub (#2370).
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, test } from 'vitest';
import { bodyOf, buildBranch, contains, feeder, git, github, listed, pathOf, repos, runLoop, type Sent, trainRun } from './train-loop.ts';

// Every branch on origin but main, the regular train and the pull requests' own.
const trainBranches = (origin: string) =>
  git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/')
    .split('\n')
    .filter(branch => branch !== '' && branch !== 'main' && branch !== 'train' && !branch.startsWith('issue-'))
    .toSorted();

// The head and title of each pull request tf opened.
const opened = (sent: Sent[]) =>
  sent.flatMap(request => (request.method === 'POST' && pathOf(request) === '/pulls' ? [[bodyOf(request).head, bodyOf(request).title]] : []));

// Pull requests whose heads were committed an hour ago, so they have waited long enough to start a train (#2618).
const longWaiting = (pulls: number[]) => {
  process.env.GIT_COMMITTER_DATE = new Date(Date.now() - 60 * 60_000).toISOString();
  try {
    return repos(pulls);
  } finally {
    delete process.env.GIT_COMMITTER_DATE;
  }
};

/** The names tf gives each kind of train it starts (#2580). */
describe.skip('Under merge = train, a train is named by what it is', () => {
  /**
   * A second regular train, started for the pull requests waiting over 30 minutes behind one in flight (#2217, #2618),
   * is `train-2`: the lowest free number. Nothing failed, so nothing in its name says "fix".
   */
  test('Pull requests waiting over 30 minutes behind a train in flight start train-2, titled "Train 2"', async () => {
    const { origin, author, checkout, heads } = longWaiting([12, 13, 14, 15]);
    const train = buildBranch(author, 'train', [12], heads);
    const fixture = github([...[12, 13, 14, 15].map(number => feeder(number, heads[number] ?? '')), { number: 40, ref: 'train', sha: train, autoMerge: true }]);
    fixture.runs(train, trainRun(9, train, null, 'in_progress'));
    const loop = await runLoop(checkout, fixture.dir);
    await expect.poll(() => opened(loop.sent()), { timeout: 30_000 }).toEqual([['train-2', 'Train 2']]);
    expect(trainBranches(origin)).toEqual(['train-2']);
    expect([13, 14, 15].map(number => contains(origin, heads[number] ?? '', 'refs/heads/train-2'))).toEqual([true, true, true]);
  }, 90_000);

  /**
   * The two halves of a failed train are named after the train's pull request, so each points at the run that failed.
   */
  test('A failed train #40 of two pull requests splits into split-40-a and split-40-b, titled as halves of #40', async () => {
    const { origin, author, checkout, heads } = repos([12, 15]);
    const train = buildBranch(author, 'train', [12, 15], heads);
    const fixture = github([feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? ''), { number: 40, ref: 'train', sha: train, autoMerge: true }]);
    fixture.runs(train, trainRun(900, train, 'failure'));
    const loop = await runLoop(checkout, fixture.dir);
    await expect
      .poll(() => opened(loop.sent()), { timeout: 30_000 })
      .toEqual([
        ['split-40-a', 'Split of #40, half a'],
        ['split-40-b', 'Split of #40, half b'],
      ]);
    expect(trainBranches(origin)).toEqual(['split-40-a', 'split-40-b']);
    expect(contains(origin, heads[12] ?? '', 'refs/heads/split-40-a')).toBe(true);
    expect(contains(origin, heads[15] ?? '', 'refs/heads/split-40-b')).toBe(true);
  }, 90_000);

  /** A half that fails and splits again adds a letter, so the name still points at the train that failed first. */
  test('A failed half split-40-a of two pull requests splits into split-40-aa and split-40-ab', async () => {
    const { origin, author, checkout, heads } = repos([12, 15, 18]);
    const half = buildBranch(author, 'split-40-a', [12, 15], heads);
    const fixture = github([
      feeder(12, heads[12] ?? ''),
      feeder(15, heads[15] ?? ''),
      feeder(18, heads[18] ?? ''),
      { number: 41, ref: 'split-40-a', sha: half, autoMerge: true },
    ]);
    fixture.runs(half, trainRun(900, half, 'failure'));
    const loop = await runLoop(checkout, fixture.dir);
    await expect
      .poll(() => opened(loop.sent()), { timeout: 30_000 })
      .toEqual([
        ['split-40-aa', 'Split of #40, half aa'],
        ['split-40-ab', 'Split of #40, half ab'],
      ]);
    await expect.poll(() => trainBranches(origin), { timeout: 30_000 }).toEqual(['split-40-aa', 'split-40-ab']);
  }, 90_000);

  /** A failed train's lone pull request is held at the head that failed on `culprit-<N>`, with no pull request (#1961). */
  test('A failed train of one pull request #12 holds it on culprit-12 and opens no pull request', async () => {
    const { origin, author, checkout, heads } = repos([12]);
    const train = buildBranch(author, 'train', [12], heads);
    const fixture = github([feeder(12, heads[12] ?? ''), { number: 40, ref: 'train', sha: train, autoMerge: true }]);
    fixture.runs(train, trainRun(900, train, 'failure'));
    const loop = await runLoop(checkout, fixture.dir);
    await expect.poll(() => trainBranches(origin), { timeout: 30_000 }).toEqual(['culprit-12']);
    expect(git(origin, 'rev-parse', 'refs/heads/culprit-12')).toBe(train);
    expect(opened(loop.sent())).toEqual([]);
  }, 90_000);

  /** `tf fork <N>` gives N a train of its own, `fork-<N>` (#2447). */
  test('tf fork 15 opens fork-15, titled "Fork of #15"', async () => {
    const { origin, checkout, heads } = repos([12, 15]);
    const fixture = github([feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? '')]);
    fixture.write('pulls.json', listed({ number: 41, ref: 'fork-15', sha: '' }));
    const { log } = await proxyRequests();
    const env = { ...process.env, ...proxyEnv(fixture.dir, log), GH_TOKEN: 'gho_fork', XDG_RUNTIME_DIR: runtimeDir() };
    await promisify(execFile)(cli[0], [...cli.slice(1), 'fork', '15'], { cwd: checkout, env, encoding: 'utf8' });
    expect(trainBranches(origin)).toEqual(['fork-15']);
    expect(opened(requestLog(log) as Sent[])).toEqual([['fork-15', 'Fork of #15']]);
  }, 60_000);
});

/**
 * When main's run fails, every train built on that main is suspect: its result says nothing about its riders. Runners
 * are scarce, so tf cancels those trains' runs at once, drops their splits, and starts no new train or split until the
 * fixer's change lands. Trains built before main broke run on and land as usual (#3542, #2462). Driven through `tf run`
 * against a local origin and fixture GitHub (#2370).
 */
import { describe, expect, test } from 'vitest';
import { branchHead, buildBranch, feeder, fixTrains, github, landOnMain, pathOf, repos, runLoop, trainRun } from './train-loop.ts';

// The fixer's `red` issue, as tf files it: its body names the commit main's run failed on (#2464).
const failingAt = (fixture: ReturnType<typeof github>, sha: string) =>
  fixture.write('issues?labels=red&state=open&per_page=100.json', [
    {
      number: 14,
      title: `main fails at ${sha.slice(0, 7)}`,
      body: `tests.yml run 7 on main failed at ${sha}: https://github.com/thekevinscott/twilightfactory/actions/runs/7`,
      labels: [{ name: 'red' }],
      state: 'open',
    },
  ]);

// A tests run on main as GitHub lists it among all of the repository's runs.
const mainRun = (id: number, sha: string, conclusion: string) => ({
  ...trainRun(id, sha, conclusion),
  name: 'Tests',
  display_title: 'Tests',
  path: '.github/workflows/tests.yml',
  event: 'workflow_dispatch',
  head_branch: 'main',
  run_attempt: 1,
  pull_requests: [],
});

const cancels = (loop: Awaited<ReturnType<typeof runLoop>>, id: number) =>
  loop.sent().filter(request => request.method === 'POST' && pathOf(request) === `/actions/runs/${id}/cancel`).length;

/** What tf does with the trains while main fails (#3542). */
describe.skip('Under merge = train, while main fails', () => {
  /** The regular train built on the failing commit tests nothing useful, so its run is cancelled and nothing rebuilds it yet. */
  test('It cancels the run of a train built on the failing main and leaves the train as it is', async () => {
    const { origin, author, checkout, main, heads } = repos([12, 15]);
    const train = buildBranch(author, 'train', [12, 15], heads);
    const fixture = github([feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? ''), { number: 40, ref: 'train', sha: train, autoMerge: true }]);
    fixture.runs(train, trainRun(9, train, null, 'in_progress'));
    fixture.write('actions/runs/9/cancel.202.json', {});
    failingAt(fixture, main);
    const loop = await runLoop(checkout, fixture.dir);
    await expect.poll(() => cancels(loop, 9), { timeout: 30_000 }).toBeGreaterThan(0);
    await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(4);
    expect(branchHead(origin, 'train')).toBe(train);
    expect(fixTrains(origin)).toEqual([]);
  }, 90_000);

  /** A train built before main broke was tested on a good main, so its run goes on and it lands as usual (#2462). */
  test('It leaves the run of a train built before main broke', async () => {
    const { origin, author, checkout, heads } = repos([12]);
    const train = buildBranch(author, 'train', [12], heads);
    const broken = landOnMain(author, 'broken.txt');
    const fixture = github([feeder(12, heads[12] ?? ''), { number: 40, ref: 'train', sha: train, autoMerge: true }]);
    fixture.mainHead(broken);
    fixture.runs(train, trainRun(9, train, null, 'in_progress'));
    fixture.write('actions/runs/9/cancel.202.json', {});
    failingAt(fixture, broken);
    const loop = await runLoop(checkout, fixture.dir);
    await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(4);
    expect(cancels(loop, 9)).toBe(0);
    expect(branchHead(origin, 'train')).toBe(train);
  }, 90_000);

  /** A split built on the failing main is dropped: its run is cancelled and its branch deleted, so its pull requests rejoin one train later. */
  test('It cancels and drops a split built on the failing main', async () => {
    const { origin, author, checkout, main, heads } = repos([12, 15]);
    const split = buildBranch(author, 'split-39-a', [12, 15], heads);
    const fixture = github([feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? ''), { number: 40, ref: 'split-39-a', sha: split, autoMerge: true }]);
    fixture.runs(split, trainRun(9, split, null, 'in_progress'));
    fixture.write('actions/runs/9/cancel.202.json', {});
    failingAt(fixture, main);
    const loop = await runLoop(checkout, fixture.dir);
    await expect.poll(() => cancels(loop, 9), { timeout: 30_000 }).toBeGreaterThan(0);
    await expect.poll(() => fixTrains(origin), { timeout: 30_000 }).toEqual([]);
    await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(4);
    expect(branchHead(origin, 'train')).toBe('');
  }, 90_000);

  /** No new train starts until the fixer's change lands: one built now would sit on the failing main. */
  test('It builds no train for waiting pull requests', async () => {
    const { origin, checkout, main, heads } = repos([12]);
    const fixture = github([feeder(12, heads[12] ?? '')]);
    failingAt(fixture, main);
    const loop = await runLoop(checkout, fixture.dir);
    await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(4);
    expect(branchHead(origin, 'train')).toBe('');
    expect(fixTrains(origin)).toEqual([]);
  }, 90_000);

  /**
   * A later run on main passed while the fixer is still open, so main no longer fails and the train goes again. The
   * fixer rides its own fork either way (#3650).
   */
  test('It builds a train once a run on a later main passes, while the red issue is still open', async () => {
    const { origin, author, checkout, main, heads } = repos([12]);
    const later = landOnMain(author, 'later.txt');
    const fixture = github([feeder(12, heads[12] ?? '')]);
    fixture.mainHead(later);
    failingAt(fixture, main);
    fixture.write('actions/runs.json', {
      total_count: 2,
      workflow_runs: [mainRun(8, later, 'success'), mainRun(7, main, 'failure')],
    });
    await runLoop(checkout, fixture.dir);
    await expect.poll(() => branchHead(origin, 'train'), { timeout: 40_000 }).not.toBe('');
  }, 90_000);
});

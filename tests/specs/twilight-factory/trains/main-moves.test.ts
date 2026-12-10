/**
 * Main moving under trains, from outside (#2379). Main moves whenever a train or fix train lands, often while other
 * trains are still testing. These specs check that tf never cuts a run short when that happens, that main moving alone
 * rebuilds nothing, that a train GitHub marks as conflicting is rebuilt once its run has ended (#2462), and that pull requests waiting behind a train in flight start a train
 * of their own once enough pile up (#2217). They watch only what tf pushes to the origin and sends GitHub (#2367).
 */
import { test } from 'curtaincall/vitest';
import { describe, expect, vi } from 'vitest';
import { branch, commitOn, contains, env, fixture, git, moveMain, opened, pushed, pushTrain, type RunOn, TRAIN_PR, trainRepo } from './train-harness.ts';

// How many times tf has asked GitHub for the run on `sha`: once per train tick for each open train at that head.
const asked = (log: string, sha: string) => requestLog(log).filter(({ url }) => url.includes(`head_sha=${sha}`)).length;

// Resolves once tf has run a few more ticks that read the run on `sha`.
const ticked = async (log: string, sha: string, more = 3) => {
  const from = asked(log, sha);
  await vi.waitFor(
    () => {
      if (asked(log, sha) < from + more) {
        throw new Error(`tf has not ticked ${more} more times on ${sha}`);
      }
    },
    { timeout: 15_000, interval: 100 },
  );
};

// Lands `head` on main with a merge commit, as GitHub lands a train's pull request. Returns main's new head.
const land = (cwd: string, head: string, message: string) => {
  git(cwd, 'fetch', '-q', 'origin', 'main');
  git(cwd, 'checkout', '-q', '--detach', 'origin/main');
  git(cwd, 'merge', '-q', '--no-ff', '-m', message, head);
  git(cwd, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  const sha = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'checkout', '-q', 'main');
  return sha;
};

const running: RunOn = { status: 'in_progress', at: '2099-01-01T01:00:00Z' };
const ended = (conclusion: 'success' | 'failure'): RunOn => ({ status: 'completed', conclusion, at: '2099-01-01T01:30:00Z' });

/** What tf does to trains when main moves under them, and to pull requests waiting behind a train in flight (#2379). */
describe('Trains when main moves', () => {
  /**
   * The regular train's run tests the train as built, and rebuilding the branch mid-run would cancel it. So while its
   * run is in progress tf leaves `train` alone even behind main. Main requires its check but not up to date, so once the
   * run passes, auto-merge lands the train as it is: tf rebuilds nothing for main moving alone (#2379, #2462).
   */
  test('It leaves the regular train alone behind main while its run is in progress, and after the run passes', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const train = pushTrain(cwd, main, heads);
    moveMain(cwd);
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(heads, { train, runs: { [train]: running } }), log: requests.log, cwd, env });

    await ticked(requests.log, train);
    expect(branch(origin, 'train')).toBe(train);

    proxyEnv(fixture(heads, { train, runs: { [train]: ended('success') } }), requests.log);
    await ticked(requests.log, train);
    expect(branch(origin, 'train')).toBe(train);
    expect(opened(requests.log)).toEqual([]);
  }, 45_000);

  /**
   * A train behind main that GitHub marks as conflicting can't land, but rebuilding it mid-run would still cancel its
   * run. tf leaves it until the run ends, then rebuilds it on the new main with its riders (#2379, #2462).
   */
  test('It leaves a conflicting regular train alone while its run is in progress, then rebuilds it on the new main once the run fails', async ({
    terminal,
  }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const train = pushTrain(cwd, main, heads);
    const newMain = moveMain(cwd);
    const requests = await proxyRequests();
    const conflicting = [TRAIN_PR];
    await startTf(terminal, { fixture: fixture(heads, { train, conflicting, runs: { [train]: running } }), log: requests.log, cwd, env });

    await ticked(requests.log, train);
    expect(branch(origin, 'train')).toBe(train);

    proxyEnv(fixture(heads, { train, conflicting, runs: { [train]: ended('failure') } }), requests.log);
    const rebuilt = await pushed(origin, 'train', head => head !== train);
    expect([contains(origin, newMain, rebuilt), ...[...heads.values()].map(head => contains(origin, head, rebuilt))]).toEqual([true, true, true]);
  }, 45_000);

  /**
   * When one fix train lands, every other fix train falls behind main. Rebuilding one whose run is in progress would
   * cancel that run, so each landing would throw away the others' runs. tf leaves it until its run ends. Behind main
   * alone it then lands as it is; one GitHub marks as conflicting is rebuilt on the new main (#2379, #2320, #2462).
   */
  test('It leaves a conflicting fix train alone while its run is in progress, then rebuilds it on the new main once the run ends', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const fixTrain = pushTrain(cwd, main, heads, 'train-fix-12');
    const newMain = moveMain(cwd);
    const fixTrains = [{ number: 50, branch: 'train-fix-12', sha: fixTrain }];
    const conflicting = [50];
    const requests = await proxyRequests();
    await startTf(terminal, {
      fixture: fixture(heads, { fixTrains, conflicting, runs: { [fixTrain]: { ...running, branch: 'train-fix-12' } } }),
      log: requests.log,
      cwd,
      env,
    });

    await ticked(requests.log, fixTrain);
    expect(branch(origin, 'train-fix-12')).toBe(fixTrain);

    proxyEnv(fixture(heads, { fixTrains, conflicting, runs: { [fixTrain]: { ...ended('success'), branch: 'train-fix-12' } } }), requests.log);
    const rebuilt = await pushed(origin, 'train-fix-12', head => head !== fixTrain);
    expect([contains(origin, newMain, rebuilt), ...[...heads.values()].map(head => contains(origin, head, rebuilt))]).toEqual([true, true, true]);
    expect(branch(origin, 'train')).toBe('');
  }, 45_000);

  /**
   * One fix train landing moves main to include its members, while another fix train is mid-run. The other keeps its
   * run and its branch. The landed one's branch is deleted, and its members, now on main, ride no train again, so
   * nothing rebuilds them and no pull request opens for them (#2379, #2320).
   */
  test('It keeps a fix train mid-run when another lands, and deletes the landed one without rebuilding its members', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const landed = pushTrain(cwd, main, new Map([[12, heads.get(12) ?? '']]), 'train-fix-12');
    const testing = pushTrain(cwd, main, new Map([[15, heads.get(15) ?? '']]), 'train-fix-15');
    const newMain = land(cwd, landed, 'Merge pull request #50 from thekevinbot/train-fix-12');
    const requests = await proxyRequests();
    await startTf(terminal, {
      fixture: fixture(heads, {
        fixTrains: [{ number: 51, branch: 'train-fix-15', sha: testing }],
        runs: { [testing]: { ...running, branch: 'train-fix-15' } },
      }),
      log: requests.log,
      cwd,
      env,
    });

    await vi.waitFor(() => expect(branch(origin, 'train-fix-12')).toBe(''), { timeout: 15_000, interval: 100 });
    await ticked(requests.log, testing);
    expect(branch(origin, 'train-fix-15')).toBe(testing);
    expect(branch(origin, 'train')).toBe('');
    expect(branch(origin, 'main')).toBe(newMain);
    expect(opened(requests.log)).toEqual([]);
  }, 45_000);

  /**
   * A pull request opened while the train is testing waits for the next train: tf leaves `train` alone, so the run in
   * flight finishes, and starts nothing for one pull request that has waited only a moment (#2379, #2217).
   */
  test('It leaves the train in flight alone and starts no other train for one new pull request that has just arrived', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const train = pushTrain(cwd, main, new Map([[12, heads.get(12) ?? '']]));
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(heads, { train, runs: { [train]: running } }), log: requests.log, cwd, env });

    await ticked(requests.log, train, 5);
    expect([branch(origin, 'train'), branch(origin, 'train-fix-15')]).toEqual([train, '']);
    expect(opened(requests.log)).toEqual([]);
  }, 45_000);

  /**
   * Once three pull requests wait behind a train in flight, they start another train rather than wait for it: built
   * on main as `train-fix-<lowest>` with its own pull request into main, while `train` and its run are untouched
   * (#2379, #2217).
   */
  test('It starts another train on main as train-fix-<lowest> once three pull requests wait behind the train in flight', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15, 17, 19]);
    const train = pushTrain(cwd, main, new Map([[12, heads.get(12) ?? '']]));
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(heads, { train, runs: { [train]: running } }), log: requests.log, cwd, env });

    const next = await pushed(origin, 'train-fix-15');
    expect([15, 17, 19, 12].map(pull => contains(origin, heads.get(pull) ?? '', next))).toEqual([true, true, true, false]);
    expect(contains(origin, main, next)).toBe(true);
    await vi.waitFor(() => expect(opened(requests.log)).toContainEqual(expect.objectContaining({ head: 'train-fix-15', base: 'main' })), {
      timeout: 15_000,
    });
    expect(branch(origin, 'train')).toBe(train);
  }, 45_000);

  /**
   * One pull request that has waited over 30 minutes since its head was committed starts another train on its own,
   * so a lone pull request is not held back by a long train run (#2379, #2217).
   */
  test('It starts another train on main as train-fix-<N> for one pull request waiting over 30 minutes behind the train in flight', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12]);
    process.env.GIT_COMMITTER_DATE = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    try {
      heads.set(15, commitOn(cwd, main, 'refs/pull/15/head', 'pr-15.txt', '15\n'));
    } finally {
      delete process.env.GIT_COMMITTER_DATE;
    }
    const train = pushTrain(cwd, main, new Map([[12, heads.get(12) ?? '']]));
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(heads, { train, runs: { [train]: running } }), log: requests.log, cwd, env });

    const next = await pushed(origin, 'train-fix-15');
    expect([contains(origin, main, next), contains(origin, heads.get(15) ?? '', next), contains(origin, heads.get(12) ?? '', next)]).toEqual([
      true,
      true,
      false,
    ]);
    await vi.waitFor(() => expect(opened(requests.log)).toContainEqual(expect.objectContaining({ head: 'train-fix-15', base: 'main' })), {
      timeout: 15_000,
    });
    expect(branch(origin, 'train')).toBe(train);
  }, 45_000);
});

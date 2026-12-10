/**
 * How tf reads the state of a train's "Train tests" run, from outside (#2379): a run that was cancelled, a run that
 * still waits for a runner, and a train that ends up with nothing on it. Each spec starts tf with `merge = "train"` and
 * watches only what it pushes to the repo's origin and what it sends GitHub, as #2367 asks.
 */
import { execFileSync } from 'node:child_process';
import { test } from 'curtaincall/vitest';
import { describe, expect, vi } from 'vitest';
import { branch, closedPulls, contains, env, fixture, git, opened, pushed, repo, TRAIN_PR, trainRepo } from './train-harness.ts';

// A train pushed as tf builds one, but dated long ago, so tf's own rebuild on the same main can never share its sha.
const oldTrain = (cwd: string, main: string, heads: Map<number, string>, name = 'train') => {
  const run = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', '-c', 'commit.gpgsign=false', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' },
    }).trim();
  run('checkout', '-q', '--detach', main);
  for (const [pull, head] of heads) {
    run('merge', '-q', '--no-ff', '-m', `Train: pull request #${pull} from issue-${pull}`, head);
  }
  run('push', '-q', '--force', 'origin', `HEAD:refs/heads/${name}`);
  const sha = run('rev-parse', 'HEAD');
  run('checkout', '-q', 'main');
  return sha;
};

// A train repo whose pull request heads were committed an hour ago, so each has waited over 30 minutes.
const longWaiting = (pulls: number[]) => {
  process.env.GIT_COMMITTER_DATE = new Date(Date.now() - 60 * 60_000).toISOString();
  try {
    return trainRepo(pulls);
  } finally {
    delete process.env.GIT_COMMITTER_DATE;
  }
};

const fixTrainBranches = (origin: string) => git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/train-fix-*').split('\n').filter(Boolean);

// Each train tick reads main's rulesets once, so their count in the log counts ticks.
const rulesetReads = (log: string) =>
  requestLog(log).filter(({ method, url }) => method === 'GET' && new URL(url).pathname === `/repos/${repo}/rulesets`).length;

// Resolves once tf has run `count` more train ticks, so a spec can tell that something did not happen.
const ticks = async (log: string, count = 4) => {
  const start = rulesetReads(log);
  await vi.waitFor(
    () => {
      if (rulesetReads(log) < start + count) {
        throw new Error(`only ${rulesetReads(log) - start} train ticks since the wait began`);
      }
    },
    { timeout: 15_000, interval: 100 },
  );
};

/**
 * A cancelled "Train tests" run counts as neither passed nor failed (#2232, #2379). Counted as failed, it would split
 * riders that did nothing wrong, or hold a lone one as the culprit. Counted as passed, a train would wait for a landing
 * that never comes, since the required check never passed. So tf rebuilds the train, which runs its tests again.
 */
describe('A train whose run was cancelled', () => {
  /**
   * Two riders would split into two fix trains on a failure. On a cancel, tf rebuilds `train` from main with both, and
   * pushes no fix train and opens no pull request.
   */
  test('It rebuilds a cancelled train of two pull requests with both, and splits nothing', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const train = oldTrain(cwd, main, heads);
    const requests = await proxyRequests();
    const runs = { [train]: { status: 'completed' as const, conclusion: 'cancelled' as const } };
    await startTf(terminal, { fixture: fixture(heads, { train, runs }), log: requests.log, cwd, env });

    const rebuilt = await pushed(origin, 'train', head => head !== train);
    expect([contains(origin, main, rebuilt), contains(origin, heads.get(12) ?? '', rebuilt), contains(origin, heads.get(15) ?? '', rebuilt)]).toEqual([
      true,
      true,
      true,
    ]);
    await ticks(requests.log);
    expect(fixTrainBranches(origin)).toEqual([]);
    expect(opened(requests.log)).toEqual([]);
  }, 45_000);

  /**
   * A lone rider would be held on `train-fix-<N>` as the culprit on a failure, and sent back to its agent. On a cancel,
   * tf rebuilds `train` with it instead, and holds nothing.
   */
  test('It rebuilds a cancelled train of one pull request with it, and holds no culprit', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12]);
    const train = oldTrain(cwd, main, heads);
    const requests = await proxyRequests();
    const runs = { [train]: { status: 'completed' as const, conclusion: 'cancelled' as const } };
    await startTf(terminal, { fixture: fixture(heads, { train, runs }), log: requests.log, cwd, env });

    const rebuilt = await pushed(origin, 'train', head => head !== train);
    expect(contains(origin, heads.get(12) ?? '', rebuilt)).toBe(true);
    await ticks(requests.log);
    expect(fixTrainBranches(origin)).toEqual([]);
    expect(opened(requests.log)).toEqual([]);
  }, 45_000);

  /**
   * A fix train on the current main whose run was cancelled never passes its check, so auto-merge never lands it. tf
   * rebuilds it on its branch with the same members, and splits it no further.
   */
  test('It rebuilds a cancelled fix train on the current main with its members, and splits nothing', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const fixTrain = oldTrain(cwd, main, heads, 'train-fix-12');
    const requests = await proxyRequests();
    const options = {
      fixTrains: [{ number: 42, branch: 'train-fix-12', sha: fixTrain }],
      runs: { [fixTrain]: { status: 'completed' as const, conclusion: 'cancelled' as const, branch: 'train-fix-12' } },
    };
    await startTf(terminal, { fixture: fixture(heads, options), log: requests.log, cwd, env });

    const rebuilt = await pushed(origin, 'train-fix-12', head => head !== fixTrain);
    expect([contains(origin, main, rebuilt), contains(origin, heads.get(12) ?? '', rebuilt), contains(origin, heads.get(15) ?? '', rebuilt)]).toEqual([
      true,
      true,
      true,
    ]);
    await ticks(requests.log);
    expect(fixTrainBranches(origin)).toEqual(['train-fix-12']);
    expect(opened(requests.log)).toEqual([]);
  }, 45_000);
});

/**
 * tf starts no more train runs than the runners can take (#2330, #2379). Ten runs once queued at once, so only two
 * moved and nothing landed for an hour. A train run that GitHub shows queued, waiting for a runner, means they are
 * full: until it gets one, tf builds, rebuilds, splits and starts no train, so the runs in flight finish first.
 */
describe('A train run waiting for a runner', () => {
  /**
   * A failed train of two would split into two fix trains, which starts two runs. While another fix train's run is
   * queued, tf leaves the failed train as it is and pushes no fix train for it.
   */
  test('It does not split a failed train of two while another train run is queued', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15, 20]);
    const riders = new Map([...heads].filter(([pull]) => pull !== 20));
    const fixTrain = oldTrain(cwd, main, new Map([[20, heads.get(20) ?? '']]), 'train-fix-20');
    const train = oldTrain(cwd, main, riders);
    const requests = await proxyRequests();
    const options = {
      train,
      failed: '2099-01-01T01:00:00Z',
      fixTrains: [{ number: 42, branch: 'train-fix-20', sha: fixTrain }],
      runs: { [fixTrain]: { status: 'queued' as const, branch: 'train-fix-20' } },
    };
    await startTf(terminal, { fixture: fixture(heads, options), log: requests.log, cwd, env });

    await ticks(requests.log);
    expect(fixTrainBranches(origin)).toEqual(['train-fix-20']);
    expect(branch(origin, 'train-fix-20')).toBe(fixTrain);
    expect(branch(origin, 'train')).toBe(train);
    expect(opened(requests.log)).toEqual([]);
  }, 45_000);

  /**
   * With no train open, a new pull request would get one built and opened, which starts its run. While a fix train's
   * run is queued, tf builds no `train` and opens no pull request.
   */
  test('It builds no train for a new pull request while a fix train run is queued', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 20]);
    const fixTrain = oldTrain(cwd, main, new Map([[20, heads.get(20) ?? '']]), 'train-fix-20');
    const requests = await proxyRequests();
    const options = {
      fixTrains: [{ number: 42, branch: 'train-fix-20', sha: fixTrain }],
      runs: { [fixTrain]: { status: 'queued' as const, branch: 'train-fix-20' } },
    };
    await startTf(terminal, { fixture: fixture(heads, options), log: requests.log, cwd, env });

    await ticks(requests.log);
    expect(branch(origin, 'train')).toBe('');
    expect(opened(requests.log)).toEqual([]);
  }, 45_000);

  /**
   * Pull requests waiting behind a train in flight start another train once one has waited over 30 minutes (#2217,
   * #2618). That starts a run, so while the train's own run is still queued, tf starts none and leaves `train` alone.
   */
  test('It starts no next train for pull requests waiting over 30 minutes while the train run is queued', async ({ terminal }) => {
    const { cwd, origin, main, heads } = longWaiting([12, 21, 22, 23]);
    const train = oldTrain(cwd, main, new Map([[12, heads.get(12) ?? '']]));
    const requests = await proxyRequests();
    const runs = { [train]: { status: 'queued' as const } };
    await startTf(terminal, { fixture: fixture(heads, { train, runs }), log: requests.log, cwd, env });

    await ticks(requests.log);
    expect(fixTrainBranches(origin)).toEqual([]);
    expect(branch(origin, 'train')).toBe(train);
    expect(opened(requests.log)).toEqual([]);
  }, 45_000);

  /**
   * The same pull requests behind a train whose run has a runner: tf starts their train, `train-fix-21`, and opens its
   * pull request. This shows the queued case above held back a train that would otherwise start.
   */
  test('It starts the next train for pull requests waiting over 30 minutes once the train run has a runner', async ({ terminal }) => {
    const { cwd, origin, main, heads } = longWaiting([12, 21, 22, 23]);
    const train = oldTrain(cwd, main, new Map([[12, heads.get(12) ?? '']]));
    const requests = await proxyRequests();
    const runs = { [train]: { status: 'in_progress' as const } };
    await startTf(terminal, { fixture: fixture(heads, { train, runs }), log: requests.log, cwd, env });

    const next = await pushed(origin, 'train-fix-21');
    expect([21, 22, 23].map(pull => contains(origin, heads.get(pull) ?? '', next))).toEqual([true, true, true]);
    await vi.waitFor(() => expect(opened(requests.log).map(({ head }) => head)).toContain('train-fix-21'), { timeout: 15_000 });
    expect(branch(origin, 'train')).toBe(train);
  }, 45_000);
});

/**
 * A train left with nothing to carry is closed (#2065, #2379). Whether GitHub closes a pull request whose head equals
 * its base is unconfirmed. Left open, an empty train pull request would have nothing to test and hold back the next
 * train, so tf closes it, and the next pull request opens a new one.
 */
describe('An empty train', () => {
  /** The open train's only rider closed, so its rebuild merges nothing and leaves nothing out. */
  test('It closes the open train pull request once its only rider closed, and opens none', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12]);
    const train = oldTrain(cwd, main, heads);
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(heads, { train, failed: '2099-01-01T01:00:00Z', closed: [12] }), log: requests.log, cwd, env });

    await vi.waitFor(() => expect(closedPulls(requests.log)).toContain(TRAIN_PR), { timeout: 15_000 });
    expect(await pushed(origin, 'train', head => head === main)).toBe(main);
    await ticks(requests.log);
    expect(opened(requests.log)).toEqual([]);
  }, 45_000);

  /**
   * The open train's only rider is already in main, as when another train landed it, and the train's run was cancelled.
   * Its rebuild has nothing to merge (#2232, #2462).
   */
  test('It closes the open train pull request once its only rider merged into main, and opens none', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12]);
    const train = oldTrain(cwd, main, heads);
    git(cwd, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #12', heads.get(12) ?? '');
    git(cwd, 'push', '-q', 'origin', 'HEAD:main');
    const merged = git(cwd, 'rev-parse', 'HEAD');
    const requests = await proxyRequests();
    const runs = { [train]: { status: 'completed' as const, conclusion: 'cancelled' as const } };
    await startTf(terminal, { fixture: fixture(heads, { train, runs }), log: requests.log, cwd, env });

    await vi.waitFor(() => expect(closedPulls(requests.log)).toContain(TRAIN_PR), { timeout: 15_000 });
    expect(await pushed(origin, 'train', head => head === merged)).toBe(merged);
    await ticks(requests.log);
    expect(opened(requests.log)).toEqual([]);
  }, 45_000);

  /** With no train and only a pull request GitHub marks as conflicting, there is nothing to build a train with. */
  test('It builds and opens no train when no pull request can ride one', async ({ terminal }) => {
    const { cwd, origin, heads } = trainRepo([12]);
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(heads, { conflicting: [12] }), log: requests.log, cwd, env });

    await ticks(requests.log);
    expect(branch(origin, 'train')).toBe('');
    expect(opened(requests.log)).toEqual([]);
  }, 45_000);
});

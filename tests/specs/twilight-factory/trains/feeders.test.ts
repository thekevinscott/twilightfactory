/**
 * Feeders that go wrong, from outside (#2379): a pull request GitHub marks as conflicting, two pull requests that
 * conflict with each other, and a pull request pushed or closed while its train is out. Each spec starts tf with
 * `merge = "train"` and watches only what it pushes to the repo's origin and what it sends GitHub (#2376, #2367).
 */
import { test } from 'curtaincall/vitest';
import { describe, expect, vi } from 'vitest';
import { branch, commitOn, contains, env, fixture, moveMain, opened, otherTrains, pushed, pushTrain, repo, TRAIN_PR, trainRepo } from './train-harness.ts';

type Logged = ReturnType<typeof requestLog>[number];

const isConflictsRead = ({ url, body }: Logged) => url.endsWith('/graphql') && body.includes('query Conflicts');

const isRunsRead =
  (sha: string) =>
  ({ url }: Logged) => {
    const { pathname, searchParams } = new URL(url);
    return pathname.endsWith('/actions/workflows/train-tests.yml/runs') && searchParams.get('head_sha') === sha;
  };

const isTrainBodyWrite = ({ method, url }: Logged) => method === 'PATCH' && new URL(url).pathname === `/repos/${repo}/pulls/${TRAIN_PR}`;

// Resolves once tf has sent `count` more requests matching `read` after the log's first `from`, so that many ticks passed.
const ticks = (log: string, read: (request: Logged) => boolean, count: number, from = 0) =>
  vi.waitFor(
    () => {
      const seen = requestLog(log).slice(from).filter(read).length;
      if (seen < count) {
        throw new Error(`${seen} of ${count} ticks so far`);
      }
    },
    { timeout: 15_000, interval: 100 },
  );

const headOf = (heads: Map<number, string>, pull: number) => heads.get(pull) ?? '';

/**
 * A feeder GitHub marks as conflicting with main is not a candidate: its own agent resolves the conflict first, so the
 * train goes without it (#1799).
 */
describe('A feeder that conflicts with main', () => {
  /** With another feeder open, tf builds the train from that one alone and never names the conflicting one (#2379, #1799). */
  test('It leaves a feeder GitHub marks as conflicting off the train it builds', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(heads, { conflicting: [15] }), log: requests.log, cwd, env });

    const train = await pushed(origin, 'train');
    expect([contains(origin, main, train), contains(origin, headOf(heads, 12), train), contains(origin, headOf(heads, 15), train)]).toEqual([
      true,
      true,
      false,
    ]);
    await vi.waitFor(() => expect(opened(requests.log).map(({ head }) => head)).toContain('train'), { timeout: 15_000 });
    const [body] = opened(requests.log).map(pull => pull.body ?? '');
    expect(body).toContain(`#12 at ${headOf(heads, 12)}`);
    expect(body).not.toContain('#15');
  }, 45_000);

  /** With only the conflicting feeder open there is nothing to ride, so tf pushes no train and opens no pull request (#2379, #1799). */
  test('It opens no train when the only feeder conflicts with main', async ({ terminal }) => {
    const { cwd, origin, heads } = trainRepo([12]);
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(heads, { conflicting: [12] }), log: requests.log, cwd, env });

    await ticks(requests.log, isConflictsRead, 5);
    expect(branch(origin, 'train')).toBe('');
    expect(opened(requests.log)).toEqual([]);
  }, 45_000);
});

/**
 * Two feeders that each merge onto main but not onto each other: the build merges the first, aborts the second and
 * lists it as left out in the train pull request's body, so the next tick knows not to rebuild for it (#2053).
 */
describe('A feeder that conflicts with another feeder', () => {
  /** The lower pull request rides; the other is aborted, left off `train` and listed under "Left out" (#2379, #2053). */
  test('It merges the first of two clashing feeders and lists the second as left out in the train body', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15], { clash: [12, 15] });
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(heads), log: requests.log, cwd, env });

    const train = await pushed(origin, 'train');
    expect([contains(origin, main, train), contains(origin, headOf(heads, 12), train), contains(origin, headOf(heads, 15), train)]).toEqual([
      true,
      true,
      false,
    ]);
    await vi.waitFor(() => expect(opened(requests.log).map(({ head }) => head)).toContain('train'), { timeout: 15_000 });
    const [body = ''] = opened(requests.log).map(pull => pull.body ?? '');
    const leftOut = body.indexOf("Left out, as they don't merge cleanly:");
    expect(leftOut).toBeGreaterThan(-1);
    expect(body.slice(0, leftOut)).toContain(`#12 at ${headOf(heads, 12)}`);
    expect(body.slice(leftOut)).toContain(`#15 at ${headOf(heads, 15)}`);
  }, 45_000);

  /**
   * A failed train with no riders whose body lists the one feeder as left out is left alone: tf reads the body back,
   * sees nothing new, and neither moves `train` nor rewrites the body on later ticks (#2379, #2053). Without this, a
   * drift between the body tf writes and the one it reads rebuilds the train every tick.
   */
  test('It does not rebuild a failed train for a feeder its last build left out', async ({ terminal }) => {
    const { cwd, origin, heads } = trainRepo([15], { clash: [15] });
    const main = moveMain(cwd, 'clash.txt');
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(heads), log: requests.log, cwd, env });

    const first = await requests.next(({ method, url }) => method === 'POST' && new URL(url).pathname === `/repos/${repo}/pulls`);
    const trainBody = (JSON.parse(first.body) as { body: string }).body;
    expect(trainBody).toContain(`#15 at ${headOf(heads, 15)}`);
    expect(await pushed(origin, 'train')).toBe(main);

    const from = requestLog(requests.log).length;
    proxyEnv(fixture(heads, { train: main, failed: '2099-01-01T01:00:00Z', trainBody }), requests.log);
    await ticks(requests.log, isRunsRead(main), 5, from);
    expect(requestLog(requests.log).slice(from).filter(isTrainBodyWrite)).toEqual([]);
    expect(branch(origin, 'train')).toBe(main);
  }, 45_000);
});

/**
 * A rider that gets a new commit while its train is out. While the train's run is in flight, `train` is not touched
 * (#1799). Once a train of several riders has failed, the push doesn't rebuild it: the other riders still split, and
 * the train is rebuilt once every rider has left (#1975).
 */
describe('A feeder pushed mid-train', () => {
  /** A rider's new head waits for the next train: `train` stays where it is while its run is in progress (#2379, #1799). */
  test('It leaves the train alone while its run is in progress when a rider pushes', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const train = pushTrain(cwd, main, heads);
    const pushedHeads = new Map(heads).set(15, commitOn(cwd, headOf(heads, 15), 'refs/pull/15/head', 'pr-15.txt', '15 again\n'));
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(pushedHeads, { train, runs: { [train]: { status: 'in_progress' } } }), log: requests.log, cwd, env });

    await ticks(requests.log, isRunsRead(train), 5);
    expect(branch(origin, 'train')).toBe(train);
    expect(requestLog(requests.log).filter(isTrainBodyWrite)).toEqual([]);
    expect(opened(requests.log)).toEqual([]);
  }, 45_000);

  /**
   * Of a failed train of three, #15 pushes. #12 and #18 still split onto `split-40-a` and `split-40-b`, and no train
   * carries #15. Only then is `train` rebuilt from main with #15's new head alone (#2379, #1975).
   */
  test('It still splits the other riders of a failed train when one pushes, then rebuilds with the pushed one', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15, 18]);
    const train = pushTrain(cwd, main, heads);
    const moved = commitOn(cwd, headOf(heads, 15), 'refs/pull/15/head', 'pr-15.txt', '15 again\n');
    const requests = await proxyRequests();
    await startTf(terminal, {
      fixture: fixture(new Map(heads).set(15, moved), { train, failed: '2099-01-01T01:00:00Z' }),
      log: requests.log,
      cwd,
      env,
    });

    const twelve = await pushed(origin, 'split-40-a');
    const eighteen = await pushed(origin, 'split-40-b');
    expect([contains(origin, headOf(heads, 12), twelve), contains(origin, headOf(heads, 15), twelve), contains(origin, headOf(heads, 18), twelve)]).toEqual([
      true,
      false,
      false,
    ]);
    expect([
      contains(origin, headOf(heads, 18), eighteen),
      contains(origin, headOf(heads, 15), eighteen),
      contains(origin, headOf(heads, 12), eighteen),
    ]).toEqual([true, false, false]);

    const rebuilt = await pushed(origin, 'train', head => head !== train);
    expect([
      contains(origin, main, rebuilt),
      contains(origin, moved, rebuilt),
      contains(origin, headOf(heads, 12), rebuilt),
      contains(origin, headOf(heads, 18), rebuilt),
    ]).toEqual([true, true, false, false]);
    expect(otherTrains(origin)).toEqual(['split-40-a', 'split-40-b']);
  }, 45_000);
});

/**
 * A rider closed while its failed train waits. The closed one goes on no fix train; the open riders split, and the
 * train is rebuilt once every rider has left (#1975).
 */
describe('A feeder closed mid-train', () => {
  /**
   * Of a failed train of #12, #15 and #18, #15 closes. #12 and #18 split onto `split-40-a` and `split-40-b` without it,
   * no train holds #15, and `train` is then rebuilt from main with only #21, which waited off it (#2379, #1975).
   */
  test('It splits a failed train without its closed rider and rebuilds once every rider has left', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15, 18, 21]);
    const riding = new Map([...heads].filter(([pull]) => pull !== 21));
    const train = pushTrain(cwd, main, riding);
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(heads, { train, failed: '2099-01-01T01:00:00Z', closed: [15] }), log: requests.log, cwd, env });

    const twelve = await pushed(origin, 'split-40-a');
    const eighteen = await pushed(origin, 'split-40-b');
    expect([contains(origin, headOf(heads, 12), twelve), contains(origin, headOf(heads, 15), twelve), contains(origin, headOf(heads, 18), twelve)]).toEqual([
      true,
      false,
      false,
    ]);
    expect([
      contains(origin, headOf(heads, 18), eighteen),
      contains(origin, headOf(heads, 15), eighteen),
      contains(origin, headOf(heads, 12), eighteen),
    ]).toEqual([true, false, false]);

    const rebuilt = await pushed(origin, 'train', head => head !== train);
    expect([main, ...[21, 12, 15, 18].map(pull => headOf(heads, pull))].map(sha => contains(origin, sha, rebuilt))).toEqual([true, true, false, false, false]);
    expect(otherTrains(origin)).toEqual(['split-40-a', 'split-40-b']);
  }, 45_000);
});

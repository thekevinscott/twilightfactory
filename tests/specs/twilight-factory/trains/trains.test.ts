/**
 * Trains from the outside (#2376): tf started with `merge = "train"` on a repo whose origin is a local bare repo, and
 * watched only through what it pushes there and what it sends GitHub. No spec here imports tf's code, as #2367 asks.
 */
import { test } from 'curtaincall/vitest';
import { describe, expect, vi } from 'vitest';
import { contains, env, fixture, git, opened, pushed, pushTrain, trainRepo } from './train-harness.ts';

/** What tf does under `merge = "train"`, seen from the repo's origin and GitHub's side (#2376). */
describe('Trains, from outside', () => {
  /**
   * With open pull requests and no train, tf builds `train` from main with each head merged in, pushes it, and opens
   * its pull request into main with auto-merge on, so the batch lands once its tests pass.
   */
  test('It builds the train from main with each open head and opens its pull request into main with auto-merge on', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(heads), log: requests.log, cwd, env });

    const train = await pushed(origin, 'train');
    const merges = git(origin, 'rev-list', '--first-parent', '--merges', `${main}..${train}`).split('\n');
    expect(merges.map(merge => git(origin, 'rev-parse', `${merge}^2`)).toSorted()).toEqual([...heads.values()].toSorted());
    expect(git(origin, 'rev-parse', `${merges.at(-1)}^1`)).toBe(main);

    const autoMerge = await requests.next(({ url, body }) => url.endsWith('/graphql') && body.includes('PR_41'));
    expect(opened(requests.log)).toContainEqual(expect.objectContaining({ head: 'train', base: 'main' }));
    expect(JSON.parse(autoMerge.body).variables).toEqual({ pullRequestId: 'PR_41', mergeMethod: 'MERGE' });
  }, 45_000);

  /**
   * A train whose tests failed with two pull requests on it splits: each half goes on a fix train of its own,
   * `split-<the train's pull request>-a` and `-b` (#2580), built from main and opened as a pull request into main, so
   * the halves are tested apart.
   */
  test('It splits a failed train of two pull requests into two fix trains, each with its pull request into main', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const train = pushTrain(cwd, main, heads);
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(heads, { train, failed: '2099-01-01T01:00:00Z' }), log: requests.log, cwd, env });

    const first = await pushed(origin, 'split-40-a');
    const second = await pushed(origin, 'split-40-b');
    expect([contains(origin, main, first), contains(origin, heads.get(12) ?? '', first), contains(origin, heads.get(15) ?? '', first)]).toEqual([
      true,
      true,
      false,
    ]);
    expect([contains(origin, main, second), contains(origin, heads.get(15) ?? '', second), contains(origin, heads.get(12) ?? '', second)]).toEqual([
      true,
      true,
      false,
    ]);
    await vi.waitFor(() => expect(opened(requests.log).map(({ head }) => head)).toEqual(expect.arrayContaining(['split-40-a', 'split-40-b'])), {
      timeout: 15_000,
    });
  }, 45_000);

  /**
   * A failed train with one pull request on it names that one the culprit. tf holds it on `culprit-<N>` (#2580) at the
   * head that failed, with no pull request, so nothing tests that head again and the rest ride without it (#1961).
   */
  test('It holds the lone pull request of a failed train at the failed head as the culprit, opening no pull request', async ({ terminal }) => {
    const { cwd, origin, main, heads } = trainRepo([12]);
    const train = pushTrain(cwd, main, heads);
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(heads, { train, failed: '2099-01-01T01:00:00Z' }), log: requests.log, cwd, env });

    expect(await pushed(origin, 'culprit-12')).toBe(train);
    expect(opened(requests.log)).toEqual([]);
  }, 45_000);
});

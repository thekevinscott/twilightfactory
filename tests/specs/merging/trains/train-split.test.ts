/**
 * How a failed train splits, from the outside (#2401): tf started with `merge = "train"` on a repo whose origin is a
 * local bare repo, and watched only through what it pushes there, what it sends GitHub and which agents it starts.
 * Each half of a failed batch is tested on its own, and a half that fails splits again until one pull request is left,
 * the culprit. No spec here imports tf's code, as #2367 asks.
 */
import { describe, expect, test, vi } from 'vitest';
import { standInAgents } from '../../../stand-in-agents.ts';
import { branchHead, contains, env, fixture, git, listed, members, opened, pushed, pushFixTrain, pushTrain, repo, trainRepo } from './train-repos.ts';
import { moveMain } from './train-harness.ts';

/** A failed train or fix train narrowing down to its culprit (#2401). */
describe.skip('A failed train splits', () => {
  /**
   * A failed train of four splits into its lower and upper halves by pull request number (#2401): `split-40-a` with
   * #12 and #15, `split-40-b` with #18 and #21, named after the train's pull request #40 (#2580). Each is main with
   * only its half merged in, so a passing half lands without the other, and each gets its own pull request into main.
   */
  test('It splits a failed train of four pull requests into its lower and upper halves', async () => {
    const { cwd, origin, main, heads } = trainRepo([12, 15, 18, 21]);
    const train = pushTrain(cwd, main, heads);
    const requests = await proxyRequests();
    runTf({ fixture: fixture(heads, { train, failed: '2099-01-01T01:00:00Z' }), log: requests.log, cwd, env });

    const lower = await pushed(origin, 'split-40-a');
    const upper = await pushed(origin, 'split-40-b');
    expect([contains(origin, main, lower), members(origin, lower, heads)]).toEqual([true, [12, 15]]);
    expect([contains(origin, main, upper), members(origin, upper, heads)]).toEqual([true, [18, 21]]);
    await vi.waitFor(
      () =>
        expect(opened(requests.log).map(({ head, base }) => `${head} -> ${base}`)).toEqual(
          expect.arrayContaining(['split-40-a -> main', 'split-40-b -> main']),
        ),
      { timeout: 15_000 },
    );
  }, 45_000);

  /**
   * A fix train's pull request body lists its members, one `- #N` line each (#2401), so whoever opens it on GitHub sees
   * which pull requests it tests. With an odd count the lower half takes the extra one.
   */
  test("Each fix train's pull request body lists its members", async () => {
    const { cwd, main, heads } = trainRepo([12, 15, 18]);
    const train = pushTrain(cwd, main, heads);
    const requests = await proxyRequests();
    runTf({ fixture: fixture(heads, { train, failed: '2099-01-01T01:00:00Z' }), log: requests.log, cwd, env });

    const listedIn = (head: string) =>
      opened(requests.log)
        .find(pull => pull.head === head)
        ?.body.match(/^- #\d+$/gm);
    await vi.waitFor(
      () => {
        expect(listedIn('split-40-a')).toEqual(['- #12', '- #15']);
        expect(listedIn('split-40-b')).toEqual(['- #18']);
      },
      { timeout: 15_000 },
    );
  }, 45_000);

  /**
   * A fix train whose run failed with two pull requests on it splits again (#2401): `split-39-a`, the lower half of
   * train #39, becomes `split-39-aa` with #12 and `split-39-ab` with #15, each with a pull request of its own, and its
   * own branch is deleted (#2580). Each half is now one pull request, so the next failure names the culprit.
   */
  test('It splits a failed fix train of two pull requests into one fix train per pull request', async () => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const fixTrain = pushFixTrain(cwd, main, heads, [12, 15], 'split-39-a');
    const requests = await proxyRequests();
    runTf({ fixture: fixture(heads, { fixTrains: [{ number: 40, ...fixTrain }] }), log: requests.log, cwd, env });

    const twelve = await pushed(origin, 'split-39-aa');
    const fifteen = await pushed(origin, 'split-39-ab');
    expect([contains(origin, main, twelve), members(origin, twelve, heads)]).toEqual([true, [12]]);
    expect([contains(origin, main, fifteen), members(origin, fifteen, heads)]).toEqual([true, [15]]);
    await vi.waitFor(() => expect(opened(requests.log).map(({ head }) => head)).toEqual(expect.arrayContaining(['split-39-aa', 'split-39-ab'])), {
      timeout: 15_000,
    });
    await vi.waitFor(() => expect(branchHead(origin, 'split-39-a')).toBe(''), { timeout: 15_000, interval: 100 });
  }, 45_000);

  /**
   * A split is built on the main commit its failed train was built on, not on main as it is at the split (#3535). Each
   * half then tests a subset of exactly what failed: main moving, or breaking, in the meantime can't make every half
   * fail and end the halving on an innocent pull request.
   */
  test("It builds a failed train's halves on the train's own base, even once main has moved", async () => {
    const { cwd, origin, main, heads } = trainRepo([12, 15, 18, 21]);
    const train = pushTrain(cwd, main, heads);
    const moved = moveMain(cwd);
    const requests = await proxyRequests();
    runTf({ fixture: fixture(heads, { train, failed: '2099-01-01T01:00:00Z' }), log: requests.log, cwd, env });

    const lower = await pushed(origin, 'split-40-a');
    const upper = await pushed(origin, 'split-40-b');
    expect([contains(origin, main, lower), contains(origin, moved, lower), members(origin, lower, heads)]).toEqual([true, false, [12, 15]]);
    expect([contains(origin, main, upper), contains(origin, moved, upper), members(origin, upper, heads)]).toEqual([true, false, [18, 21]]);
  }, 45_000);

  /**
   * A failed half that splits again builds its own halves on the same base it was built on (#3535), so every level of
   * the halving tests a subset of the first train that failed.
   */
  test("It builds a failed fix train's halves on the fix train's own base, even once main has moved", async () => {
    const { cwd, origin, main, heads } = trainRepo([12, 15]);
    const fixTrain = pushFixTrain(cwd, main, heads, [12, 15], 'split-39-a');
    const moved = moveMain(cwd);
    const requests = await proxyRequests();
    runTf({ fixture: fixture(heads, { fixTrains: [{ number: 40, ...fixTrain }] }), log: requests.log, cwd, env });

    const twelve = await pushed(origin, 'split-39-aa');
    const fifteen = await pushed(origin, 'split-39-ab');
    expect([contains(origin, main, twelve), contains(origin, moved, twelve), members(origin, twelve, heads)]).toEqual([true, false, [12]]);
    expect([contains(origin, main, fifteen), contains(origin, moved, fifteen), members(origin, fifteen, heads)]).toEqual([true, false, [15]]);
  }, 45_000);

  /**
   * A fix train whose run failed with one pull request on it names that one the culprit (#2401): tf starts the pull
   * request's agent, and its task carries the failed run, so the agent knows what to fix. A stand-in for Claude Code
   * shows from outside which agents tf starts.
   */
  test('It names the lone pull request of a failed fix train the culprit and starts its agent with the failed run', async () => {
    const { cwd, main, heads } = trainRepo([15]);
    git(cwd, 'push', '-q', 'origin', `${heads.get(15)}:refs/heads/issue-15`);
    const fixTrain = pushFixTrain(cwd, main, heads, [15], 'split-39-b');
    const at = `repos/${repo}`;
    const extra = {
      [`${at}/pulls/15.json`]: listed(15, 'issue-15', heads.get(15) ?? ''),
      'graphql#PullRequestDetails.json': {
        data: { repository: { pr15: { number: 15, title: 'Pull request 15', body: '', closingIssuesReferences: { nodes: [] } } } },
      },
      // The head commit's date stands for tf's last push, from before the failed run.
      [`${at}/commits/${heads.get(15)}.json`]: { sha: heads.get(15), commit: { committer: { date: '2099-01-01T00:00:00Z' } } },
      [`${at}/actions/runs/40/jobs.json`]: { total_count: 0, jobs: [] },
      [`${at}/issues.json`]: [],
      [`${at}/issues/comments.json`]: [],
    };
    const { log } = await proxyRequests();
    const agents = standInAgents(cwd, { ...proxyEnv(fixture(heads, { fixTrains: [{ number: 40, ...fixTrain }], extra }), log), GH_TOKEN: env.GH_TOKEN });

    await vi.waitFor(() => expect(agents.started.map(({ name }) => name)).toContain('pr #15'), { timeout: 30_000, interval: 200 });
    expect(agents.started.find(({ name }) => name === 'pr #15')?.task).toContain(`https://github.com/${repo}/actions/runs/40`);
  }, 60_000);
});

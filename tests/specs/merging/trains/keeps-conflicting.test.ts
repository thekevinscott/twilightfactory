/**
 * A pull request that keeps conflicting with main, from outside (#2844). One that touches paths many others add to,
 * such as a move of a folder, conflicts again each time a train lands one of them, so it can wait forever. Once its
 * agent has merged main in and it conflicts again, newer pull requests that would conflict with it wait for it. The
 * spec watches only what tf pushes to the repo's origin and what it sends GitHub (#2367).
 */
import { test } from 'curtaincall/vitest';
import { describe, expect, vi } from 'vitest';
import { commitOn, contains, env, fixture, git, moveMain, opened, pushed, trainRepo } from './train-harness.ts';

const headOf = (heads: Map<number, string>, pull: number) => heads.get(pull) ?? '';

/**
 * #12 has merged main in once and conflicts with main again. Newer #15 changes the same file, newer #18 another.
 * The train goes with #18 alone: #15 waits for #12 instead of landing first and making #12 conflict once more.
 */
describe.skip('A pull request that keeps conflicting with main', () => {
  /** A newer pull request that would conflict with it stays off the train, and one that wouldn't rides (#2844). */
  test('It holds a newer clashing pull request off the train while an older one that merged main in conflicts', async ({ terminal }) => {
    const { cwd, origin, heads } = trainRepo([12], { clash: [12] });
    const between = moveMain(cwd);
    git(cwd, 'checkout', '-q', '--detach', headOf(heads, 12));
    git(cwd, 'merge', '-q', '--no-ff', '-m', 'Merge main into issue-12', between);
    git(cwd, 'push', '-q', '--force', 'origin', 'HEAD:refs/pull/12/head');
    heads.set(12, git(cwd, 'rev-parse', 'HEAD'));
    git(cwd, 'checkout', '-q', 'main');
    const main = moveMain(cwd, 'clash.txt', 'main\n');
    heads.set(15, commitOn(cwd, main, 'refs/pull/15/head', 'clash.txt', '15\n'));
    heads.set(18, commitOn(cwd, main, 'refs/pull/18/head', 'pr-18.txt', '18\n'));
    const requests = await proxyRequests();
    await startTf(terminal, { fixture: fixture(heads, { conflicting: [12] }), log: requests.log, cwd, env });

    const train = await pushed(origin, 'train');
    expect([main, ...[18, 15, 12].map(pull => headOf(heads, pull))].map(sha => contains(origin, sha, train))).toEqual([true, true, false, false]);
    await vi.waitFor(() => expect(opened(requests.log).map(({ head }) => head)).toContain('train'), { timeout: 15_000 });
    const [body = ''] = opened(requests.log).map(pull => pull.body ?? '');
    expect(body).not.toContain('#15');
  }, 45_000);
});

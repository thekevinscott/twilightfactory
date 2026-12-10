/**
 * Forking a train: `tf fork <N>` starts a fix train that holds only pull request N, built on main and tested on its
 * own, and takes N off the regular train. It exists so a pull request stuck on a train that keeps failing whole, as
 * #2291 was on #2390, can land by itself (#2447). Driven through `tf fork` against a local origin and fixture GitHub
 * (#2370).
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, test } from 'vitest';
import { bodyOf, buildBranch, contains, feeder, github, listed, mutation, pathOf, repos, type Sent, trainRun } from './train-loop.ts';

// An origin with #12 and #15 on the regular train, its pull request #40 in the middle of its run, and `tf fork 15`
// run in tf's checkout. GitHub answers the new pull request as #41.
const forked = async () => {
  const { origin, author, checkout, heads } = repos([12, 15]);
  const train = buildBranch(author, 'train', [12, 15], heads);
  const fixture = github([feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? ''), { number: 40, ref: 'train', sha: train, autoMerge: true }]);
  fixture.runs(train, trainRun(9, train, null, 'in_progress'));
  fixture.write('pulls.json', listed({ number: 41, ref: 'train-fix-15', sha: '' }));
  const { log } = await proxyRequests();
  const env = { ...process.env, ...proxyEnv(fixture.dir, log), GH_TOKEN: 'gho_fork', XDG_RUNTIME_DIR: runtimeDir() };
  await promisify(execFile)(cli[0], [...cli.slice(1), 'fork', '15'], { cwd: checkout, env, encoding: 'utf8' });
  return { origin, heads, sent: requestLog(log) as Sent[] };
};

/** Forking one pull request off a regular train in flight (#2447). */
describe('Under merge = train, forking pull request A off a train in flight that carries it', () => {
  /**
   * The fork is a fix train named after A, built on main with A's head and nothing else, so its run tests A alone and
   * its pull request into main lands it like any fix train.
   */
  test('gives a train-fix-A branch with only A, whose pull request into main has auto-merge on', async () => {
    const { origin, heads, sent } = await forked();
    expect(contains(origin, heads[15] ?? '', 'refs/heads/train-fix-15')).toBe(true);
    expect(contains(origin, heads[12] ?? '', 'refs/heads/train-fix-15')).toBe(false);
    const opened = sent.filter(request => request.method === 'POST' && pathOf(request) === '/pulls');
    expect(opened.map(request => [bodyOf(request).head, bodyOf(request).base])).toEqual([['train-fix-15', 'main']]);
    const autoMerge = sent.map(request => mutation(request, 'enablePullRequestAutoMerge')).filter(variables => variables !== undefined);
    expect(autoMerge.map(variables => variables.pullRequestId)).toEqual(['PR_41']);
  }, 60_000);

  /**
   * A leaves the regular train: it is rebuilt on main without A and keeps its other riders, so a failure of either
   * train no longer holds back the other.
   */
  test('takes A off the regular train and keeps the others on it', async () => {
    const { origin, heads } = await forked();
    expect(contains(origin, heads[15] ?? '', 'refs/heads/train')).toBe(false);
    expect(contains(origin, heads[12] ?? '', 'refs/heads/train')).toBe(true);
  }, 60_000);
});

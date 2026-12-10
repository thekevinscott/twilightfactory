/**
 * tf starts no more train runs than the repository's runners can take (#2330). Ten "Train tests" runs once waited on
 * GitHub at once, so only two moved and nothing landed for an hour. A train run still waiting for a runner shows the
 * runners are full, whatever their limit in that repository, so tf starts no other until it gets one. Driven through
 * `tf run` against a local origin and fixture GitHub (#2370).
 */
import { expect, test } from 'vitest';
import { branchHead, buildBranch, feeder, github, landOnMain, repos, runLoop, trainRun } from './train-loop.ts';

/**
 * A fix train that conflicts with main would be rebuilt, which starts its run again (#2462). While another train's run
 * still waits for a runner, that run would only queue behind it, so tick after tick leaves the fix train as it is.
 */
test('Under merge = train, a tick starts no train run while another train run waits for a runner', async () => {
  const { origin, author, checkout, heads } = repos([12, 15]);
  const behind = buildBranch(author, 'train-fix-12', [12], heads);
  const queued = buildBranch(author, 'train-fix-15', [15], heads);
  landOnMain(author);
  const fixture = github([
    feeder(12, heads[12] ?? ''),
    feeder(15, heads[15] ?? ''),
    { number: 41, ref: 'train-fix-12', sha: behind, autoMerge: true, conflicting: true },
    { number: 42, ref: 'train-fix-15', sha: queued, autoMerge: true },
  ]);
  fixture.runs(behind, trainRun(9, behind, 'success'));
  fixture.runs(queued, trainRun(10, queued, null, 'queued'));
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(6);
  expect(branchHead(origin, 'train-fix-12')).toBe(behind);
}, 90_000);

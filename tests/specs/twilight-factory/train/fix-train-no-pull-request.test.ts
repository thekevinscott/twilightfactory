/**
 * Under merge = "train", a split that can't open its fix trains' pull requests must not stop every other train (#2389).
 * A failed fix train whose lowest pull request had left it split every tick: the split rebuilt no branch under its
 * pull request, so its failed run stayed, and GitHub refused the new fix trains' pull requests. Each split counted as a
 * started run, so the regular train waited, and nothing landed for hours. Driven through `tf run` against a local
 * origin and fixture GitHub (#2370).
 */
import { rmSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { buildBranch, commit, contains, feeder, git, github, pushPull, repo, repos, runLoop, trainRun } from './train-loop.ts';

/**
 * #12 pushes after its fix train of #12, #15 and #18 failed, so the split leaves train-fix-12 at its failed head, and
 * GitHub refuses the pull requests of train-fix-15 and train-fix-18. #20, in no fix train, must still ride a regular
 * train, and tf reports that a fix train has no pull request.
 */
test('Under merge = train, a split whose fix trains get no pull request still lets the regular train build', async () => {
  const { origin, author, checkout, heads } = repos([12, 15, 18, 20]);
  const failed = buildBranch(author, 'train-fix-12', [12, 15, 18], heads);
  git(author, 'checkout', '-q', 'issue-12');
  const pushed = commit(author, 'pull-12-again.txt');
  pushPull(author, 12, pushed);
  git(author, 'checkout', '-q', 'main');
  const fixture = github([
    feeder(12, pushed),
    feeder(15, heads[15] ?? ''),
    feeder(18, heads[18] ?? ''),
    feeder(20, heads[20] ?? ''),
    { number: 40, ref: 'train-fix-12', sha: failed, autoMerge: true },
  ]);
  fixture.runs(failed, trainRun(7, failed, 'failure'));
  fixture.failedJob(7);
  // GitHub refuses every pull request tf opens.
  rmSync(path.join(fixture.dir, 'api.github.com', 'repos', repo, 'pulls.json'));
  fixture.write('pulls.422.json', { message: 'Validation Failed' });
  const loop = await runLoop(checkout, fixture.dir);
  await expect.poll(() => contains(origin, heads[20] ?? '', 'refs/heads/train'), { timeout: 30_000 }).toBe(true);
  await expect.poll(loop.output, { timeout: 30_000 }).toContain('tf: train: a fix train has no pull request');
}, 90_000);

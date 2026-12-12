/**
 * A culprit's agent must start with the failed train run that named it, even when main moves between the tick that
 * named it and the start of its agent. #2189 lost its failures that way: its agent only merged main, pushed, and the
 * pull request rode the next train with the failure unfixed (#2211). Driven through `tf run` against a local origin
 * and fixture GitHub, with the spec answering agent starts as the mod would (#2370).
 */
import { expect, test } from 'vitest';
import { buildBranch, feeder, github, landOnMain, repo, repos, runLoop, trainRun } from './train-loop.ts';

/**
 * The tick names the pull request the culprit and asks for its agent. Main moves before the agent's task is read, as
 * another train lands. The task must still carry the failed run, or the agent has nothing to fix (#2211).
 */
test.skip("A culprit's agent task carries its failed train run though main moved after it was named", async () => {
  const { author, checkout, heads } = repos([12]);
  const fix = buildBranch(author, 'split-40-a', [12], heads);
  const fixture = github([feeder(12, heads[12] ?? ''), { number: 41, ref: 'split-40-a', sha: fix, autoMerge: true }]);
  fixture.runs(fix, trainRun(900, fix, 'failure'));
  const loop = await runLoop(checkout, fixture.dir, { mod: true });
  await expect.poll(() => loop.starts(12), { timeout: 30_000 }).toBe(1);
  landOnMain(author);
  const prompt = await loop.prompt(12);
  expect(prompt).toContain(`https://github.com/${repo}/actions/runs/900`);
}, 90_000);

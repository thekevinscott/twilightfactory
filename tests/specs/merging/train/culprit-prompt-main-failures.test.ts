/**
 * A culprit's agent task must not tell it that every failure in its train run is its to fix. A failure that also fails
 * on main's tested head belongs to tf's failing-main fixer, and AGENTS.md says to keep to your own change. The issue-3211
 * agent followed the old task and fixed main's broken spec in its pull request, duplicating the fixer's (#3486). Driven
 * through `tf run` against a local origin and fixture GitHub, with the spec answering agent starts as the mod would.
 */
import { expect, test } from 'vitest';
import { buildBranch, feeder, github, repos, runLoop, trainRun } from './train-loop.ts';

/**
 * A lone pull request's fix train fails, which names it the culprit. Its agent's task carries the run, and says that a
 * failure main's tested head also has is not the culprit's to fix (#3486).
 */
test.skip("A culprit's agent task leaves failures main also has to main's fixer", async () => {
  const { checkout, author, heads } = repos([12]);
  const fix = buildBranch(author, 'split-40-a', [12], heads);
  const fixture = github([feeder(12, heads[12] ?? ''), { number: 41, ref: 'split-40-a', sha: fix, autoMerge: true }]);
  fixture.runs(fix, trainRun(900, fix, 'failure'));
  const loop = await runLoop(checkout, fixture.dir, { mod: true });
  await expect.poll(() => loop.starts(12), { timeout: 30_000 }).toBe(1);
  const prompt = await loop.prompt(12);
  expect(prompt).not.toContain('Every failure below is yours to fix');
  expect(prompt).toContain("A failure that also fails on main's tested head is not yours to fix");
}, 90_000);

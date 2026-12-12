/**
 * Under merge = "train", a failed train with more than one pull request splits into fix trains, and a failed train with
 * one sends that pull request back to its agent with the failure (#1856). Before, both waited forever. Driven through
 * `tf run` against a local origin and fixture GitHub, with the spec answering agent starts as the mod would (#2370).
 * The file's tests share one loop, reset between them (#3669).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { sharedLoop } from './shared-loop.ts';
import { branchHead, buildBranch, feeder, fixTrains, github, landOnMain, repo, trainRun } from './train-loop.ts';

const { repos, runLoop } = sharedLoop();

// Run `id` at `sha` as tf keeps it in the checkout, with its failed job's annotation, which tf reads from there (#3394).
const storeFailedRun = (checkout: string, id: number, sha: string) => {
  const dir = path.join(checkout, '.twilightfactory', 'runs');
  mkdirSync(dir, { recursive: true });
  const job = {
    id: 70,
    name: 'test (1)',
    status: 'completed',
    conclusion: 'failure',
    startedAt: '',
    completedAt: '',
    step: 'Run tests',
    annotations: ['expected 1 to be 2'],
  };
  const run = { id, workflow: 'train-tests.yml', branch: 'train', sha, status: 'completed', conclusion: 'failure', attempt: 1, jobs: [job] };
  writeFileSync(path.join(dir, `${id}.json`), `${JSON.stringify(run, null, 2)}\n`);
};

// GitHub after the train's tests failed: the feeders without auto-merge, the train's pull request #40 with it.
const failedTrain = async (pulls: number[], run = 900) => {
  const { origin, author, checkout, heads } = await repos(pulls);
  const train = buildBranch(author, 'train', pulls, heads);
  const fixture = github([...pulls.map(number => feeder(number, heads[number] ?? '')), { number: 40, ref: 'train', sha: train, autoMerge: true }]);
  fixture.runs(train, trainRun(run, train, 'failure'));
  return { origin, author, checkout, fixture, train };
};

/**
 * The loop's train tick runs the split, so a failed batch moves on its own without anyone stepping in. Each half gets
 * its own branch, named after the failed train's pull request #40 (#2580).
 */
test('Under merge = train, a failed two-member train becomes two split-* branches', async () => {
  const { origin, fixture } = await failedTrain([12, 15]);
  await runLoop(fixture.dir);
  await expect.poll(() => fixTrains(origin), { timeout: 30_000 }).toEqual(['split-40-a', 'split-40-b']);
}, 90_000);

/**
 * A failed run is never retried (#1961), so main moving right after a failed train must not rebuild it with the same
 * pull requests. The loop splits it into fix trains and leaves `train` at the head that failed (#2273).
 */
test('Under merge = train, a failed train of two pull requests splits even when main moved after it failed', async () => {
  const { origin, author, fixture, train } = await failedTrain([12, 15]);
  fixture.mainHead(landOnMain(author));
  await runLoop(fixture.dir);
  await expect.poll(() => fixTrains(origin), { timeout: 30_000 }).toEqual(['split-40-a', 'split-40-b']);
  expect(branchHead(origin, 'train')).toBe(train);
}, 90_000);

/**
 * A train of one names its pull request as the culprit. Its agent starts once, and its task links the failed run and
 * carries its failure messages, so it can fix the right thing without reading GitHub itself. The failed job's annotation
 * comes from tf's copy of the run (#3394).
 */
test("Under merge = train, a failed one-member train starts its pull request's agent once, whose task carries the failure", async () => {
  const { checkout, fixture, train } = await failedTrain([12], 7);
  fixture.failedJob(7);
  storeFailedRun(checkout, 7, train);
  const loop = await runLoop(fixture.dir, { mod: true });
  await expect.poll(() => loop.starts(12), { timeout: 30_000 }).toBe(1);
  const ticks = loop.ticks();
  await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(ticks + 4);
  expect(loop.starts(12)).toBe(1);
  expect(loop.output()).toMatch(/^agent: start \{"kind":"pr","number":12,/m);
  const prompt = await loop.prompt(12);
  expect(prompt).toContain(`https://github.com/${repo}/actions/runs/7`);
  expect(prompt).toContain('  - expected 1 to be 2');
}, 90_000);

/**
 * A culprit stays named until its agent pushes or main moves (#1992). Once its agent answered the failed run with a
 * comment, the pull request must not start it again, or it would post the same comment on every tick (#2048).
 */
test("Under merge = train, a culprit whose agent commented after the failed run doesn't start its agent again", async () => {
  const { fixture } = await failedTrain([12]);
  fixture.tfComment(12, '2026-12-02T01:00:00Z');
  const loop = await runLoop(fixture.dir, { mod: true });
  await expect.poll(loop.ticks, { timeout: 30_000 }).toBeGreaterThanOrEqual(6);
  expect(loop.starts(12)).toBe(0);
}, 90_000);

/**
 * A tf comment from before the failed run answered an older failure, so the new run still starts the culprit's agent
 * (#2048).
 */
test('Under merge = train, a culprit whose last tf comment predates the failed run starts its agent', async () => {
  const { fixture } = await failedTrain([12]);
  fixture.tfComment(12, '2026-12-01T12:00:00Z');
  const loop = await runLoop(fixture.dir, { mod: true });
  await expect.poll(() => loop.starts(12), { timeout: 30_000 }).toBe(1);
}, 90_000);

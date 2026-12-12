/**
 * tf reuses one train pull request for batch after batch, so an earlier failed batch's splits carry the number of the
 * train now testing a new batch. Kevin, #3509: "What I am expecting to see is lineage preserved, even if it does not
 * mechanically match the names of the branches." The system tab draws those splits under the failed batch they came
 * from, in a card of its own, and leaves the train testing the new batch without them. Driven through the review site,
 * `tf run` and a local origin with fixture GitHub.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';
import { branchHead, buildBranch, feeder, github, repos, runLoop, trainRun } from '../../merging/train/train-loop.ts';

const WAIT_MS = 40_000;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serve = (cwd: string, env: Record<string, string | undefined>) => {
  const child: ChildProcess = spawn(cli[0], [...cli.slice(1), 'review-server'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  onTestFinished(() => {
    child.kill('SIGKILL');
  });
  return new Promise<string>((resolve, reject) => {
    let out = '';
    child.stdout?.on('data', chunk => {
      out += String(chunk);
      if (out.includes('\n')) {
        resolve(out.split('\n')[0] ?? '');
      }
    });
    child.on('exit', code => reject(new Error(`review-server exited ${code} before printing a URL`)));
  });
};

// The branches of the train cards drawn inside the top-level card `card`.
const inside = (page: Page, card: string) =>
  page.locator(`.trains > ${card} section.lane`).evaluateAll(found => found.map(each => (each as HTMLElement).dataset.branch).toSorted());

/** How the system tab draws the splits of an earlier batch on a reused train pull request (#3509). */
describe.skip('The system tab nests splits under the failed batch they came from', () => {
  /**
   * Train #40 with #12 and #15 fails run 900 and splits into split-40-a (#41) and split-40-b (#42). Then #40 carries a
   * new batch, #20 alone, whose run is in progress. The halves draw in the failed batch's card, and the train testing
   * #20 holds none of them.
   */
  test('split-40-a and split-40-b draw under the failed batch, not under train #40 testing #20', async () => {
    const { origin, author, checkout, heads } = repos([12, 15, 20]);
    appendFileSync(path.join(checkout, '.twilightfactory.toml'), '\n[review.server]\nport = 0\n');
    const failed = buildBranch(author, 'train', [12, 15], heads);
    const feeders = [feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? ''), feeder(20, heads[20] ?? '')];
    const fixture = github([feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? ''), { number: 40, ref: 'train', sha: failed, autoMerge: true }]);
    fixture.runs(failed, trainRun(900, failed, 'failure'));
    const loop = await runLoop(checkout, fixture.dir);
    await expect.poll(() => branchHead(origin, 'split-40-b'), { timeout: WAIT_MS }).not.toBe('');
    const [a, b] = [branchHead(origin, 'split-40-a'), branchHead(origin, 'split-40-b')];
    fixture.runs(a, trainRun(901, a, 'failure'));
    fixture.runs(b, trainRun(902, b, null, 'in_progress'));
    const next = buildBranch(author, 'train', [20], heads);
    fixture.runs(next, trainRun(903, next, null, 'in_progress'));
    fixture.listPulls([
      ...feeders,
      { number: 40, ref: 'train', sha: next, autoMerge: true },
      { number: 41, ref: 'split-40-a', sha: a, autoMerge: true },
      { number: 42, ref: 'split-40-b', sha: b, autoMerge: true },
    ]);
    const url = await serve(checkout, loop.env);
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' });
    onTestFinished(() => page.close());
    await page.goto(new URL('/trains/', url).href);

    await expect.poll(() => inside(page, 'section.family'), { timeout: WAIT_MS }).toEqual(['split-40-a', 'split-40-b']);
    expect(await page.locator('.trains > section.lane[data-branch="train"]').count()).toBe(1);
    expect(await inside(page, 'section.lane[data-branch="train"]')).toEqual([]);
  }, 120_000);
});

/**
 * Kevin, #2941: "Trains should nest visually. So if a train spawns sub trains, they should be contained in the broader
 * train. And clicking on that train somehow should show the whole lineage." The system tab draws a failed train's split
 * trains inside the train they came from, from tf's train lineage records (#2720), and clicking that train shows its
 * whole lineage: the train, each split under it, and which pull request was named the culprit. Driven through the
 * review site, `tf run` and a local origin with fixture GitHub.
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

const ROOT = 'section[data-pull="40"]';

// The branches of the train cards drawn inside train #40.
const nested = (page: Page) => page.locator(`${ROOT} section.lane`).evaluateAll(found => found.map(each => (each as HTMLElement).dataset.branch).toSorted());

// Each train in #40's opened lineage: its branch and pull request, how it ended, its culprit, and the train it came from.
const lineage = (page: Page) =>
  page.locator(`${ROOT} > details.lineage[open] ol.tree li`).evaluateAll(found =>
    found.map(each => {
      const item = each as HTMLElement;
      const own = (name: string) => item.querySelector(`:scope > .${name}`)?.textContent ?? null;
      return {
        branch: item.dataset.branch ?? null,
        pull: item.dataset.pull ?? null,
        result: own('result'),
        culprit: own('culprit'),
        from: (item.parentElement?.closest('li') as HTMLElement | null)?.dataset.pull ?? null,
      };
    }),
  );

/** How the system tab draws a failed train and the split trains that came from it (#2941). */
describe.skip('The system tab nests split trains in the train they came from', () => {
  /**
   * Train #40 with #12 and #15 fails run 900 and splits into split-40-a (#41) and split-40-b (#42). #40 is closed, and
   * split-40-a, with #12 alone, fails too, naming #12 the culprit. Both halves draw inside #40, none beside it, and
   * clicking #40 shows it failed, its two halves under it, split-40-a failed with culprit #12 and split-40-b testing.
   */
  test("split-40-a and split-40-b draw inside train #40, and clicking #40 shows both halves with #12 as split-40-a's culprit", async () => {
    const { origin, author, checkout, heads } = repos([12, 15]);
    appendFileSync(path.join(checkout, '.twilightfactory.toml'), '\n[review.server]\nport = 0\n');
    const train = buildBranch(author, 'train', [12, 15], heads);
    const feeders = [feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? '')];
    const fixture = github([...feeders, { number: 40, ref: 'train', sha: train, autoMerge: true }]);
    fixture.runs(train, trainRun(900, train, 'failure'));
    const loop = await runLoop(checkout, fixture.dir);
    await expect.poll(() => branchHead(origin, 'split-40-b'), { timeout: WAIT_MS }).not.toBe('');
    const [a, b] = [branchHead(origin, 'split-40-a'), branchHead(origin, 'split-40-b')];
    fixture.runs(a, trainRun(901, a, 'failure'));
    fixture.runs(b, trainRun(902, b, null, 'in_progress'));
    fixture.listPulls([...feeders, { number: 41, ref: 'split-40-a', sha: a, autoMerge: true }, { number: 42, ref: 'split-40-b', sha: b, autoMerge: true }]);
    const url = await serve(checkout, loop.env);
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' });
    onTestFinished(() => page.close());
    await page.goto(new URL('/trains/', url).href);

    await expect.poll(() => nested(page), { timeout: WAIT_MS }).toEqual(['split-40-a', 'split-40-b']);
    expect(await page.locator('.trains > section.lane').count()).toBe(0);

    await page.locator(`${ROOT} > details.lineage > summary`).click();
    await expect
      .poll(() => lineage(page), { timeout: WAIT_MS })
      .toEqual([
        { branch: null, pull: '40', result: 'failed', culprit: null, from: null },
        { branch: 'split-40-a', pull: '41', result: 'failed', culprit: 'culprit #12', from: '40' },
        { branch: 'split-40-b', pull: '42', result: 'testing', culprit: null, from: '40' },
      ]);
  }, 120_000);
});

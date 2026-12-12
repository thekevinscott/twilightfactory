/**
 * A review-site view redraws whenever what it shows changes. The redraw must keep every control's element, so a control
 * the reader is pressing or has focused stays the one on screen (#3021). Replacing the view's HTML wholesale lost a
 * click on "Start a train now" mid-press (#3017). Driven through the review site, `tf run` and a local origin with
 * fixture GitHub.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';
import { buildBranch, feeder, github, listed, repos, runLoop, trainRun } from '../../merging/train/train-loop.ts';

const WAIT_MS = 30_000;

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

/** Kevin, #3021: "every control keeps its element, focus and input across a redraw." */
describe.skip('A redraw of the system tab', () => {
  /**
   * The reader focuses "Start a train now", then #15 opens and the tab redraws to show it. The button on screen is
   * still the element the reader focused, and it keeps the focus.
   */
  test('Keeps the focused Start a train now button as the same element, with its focus', async () => {
    const { checkout, author, heads } = repos([12, 13, 14, 15]);
    appendFileSync(path.join(checkout, '.twilightfactory.toml'), '\n[review.server]\nport = 0\n');
    const train = buildBranch(author, 'train', [12], heads);
    const open = [...[12, 13, 14].map(number => feeder(number, heads[number] ?? '')), { number: 40, ref: 'train', sha: train, autoMerge: true }];
    const fixture = github(open);
    fixture.runs(train, trainRun(9, train, null, 'in_progress'));
    fixture.write('pulls.json', listed({ number: 41, ref: 'train-2', sha: '' }));
    const loop = await runLoop(checkout, fixture.dir);
    const url = await serve(checkout, loop.env);
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    onTestFinished(() => page.close());
    await page.goto(url);
    await page.locator('nav.pages').getByRole('link', { name: 'trains', exact: true }).click();
    await page.locator('section.lane[data-branch="train"]').waitFor({ timeout: WAIT_MS });
    const button = page.getByRole('button', { name: 'Start a train now' });
    await expect.poll(() => button.isEnabled(), { timeout: WAIT_MS }).toBe(true);
    await button.focus();
    const held = await button.evaluateHandle(element => element);

    fixture.listPulls([...open, { ...feeder(15, heads[15] ?? ''), conflicting: true }]);
    await page.locator('section.apart li.cell[data-pull="15"]').waitFor({ timeout: WAIT_MS });

    expect(await held.evaluate(element => ({ connected: element.isConnected, focused: document.activeElement === element }))).toEqual({
      connected: true,
      focused: true,
    });
  }, 120_000);
});

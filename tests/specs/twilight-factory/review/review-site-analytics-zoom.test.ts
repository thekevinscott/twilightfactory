/**
 * The analytics tab charts each throughput metric from its events at their own minute, and the chart zooms: zoomed in it
 * shows one bar per minute, zoomed out it sums them into hours, days and weeks, in the machine's local time (#3214).
 * Kevin wanted the graphs closer to real time than a bar per day, so the bucket follows the zoom and is never fixed.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 20_000;
const MINUTE = 60_000;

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

// A pull request merged into main at `at`, as GitHub merges one, with `lines` new lines.
const merged = (cwd: string, branch: string, pullRequest: number, lines: number, at: string) => {
  const env = { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, env, stdio: 'ignore' });
  git('checkout', '-q', '-b', branch);
  writeFileSync(path.join(cwd, `${branch}.txt`), Array.from({ length: lines }, (_, line) => `${line}\n`).join(''));
  git('add', '.');
  git('commit', '-q', '-m', branch);
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', `Merge pull request #${pullRequest} from thekevinbot/${branch}`, branch);
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
};

/** Each metric's chart zooms from minutes out to weeks, summing its events into the bucket the zoom shows. */
describe('Zoomable throughput charts on the analytics tab', () => {
  /**
   * Two pull requests merged a minute apart in the last local hour. Zoomed in to minutes, the merges chart has a bar of
   * one at each of their minutes and the lines chart their own lines. Zoomed out to hours, both fall in one bar that
   * starts at that local hour, holding their sum.
   */
  test('Zoomed in a bar per minute holds each merge; zoomed out to hours one bar sums them', async () => {
    const cwd = gitRepo();
    const hour = new Date();
    hour.setMinutes(0, 0, 0);
    const first = hour.getTime() - 30 * MINUTE;
    const second = first + MINUTE;
    merged(cwd, 'issue-5', 7, 10, new Date(first).toISOString());
    merged(cwd, 'agent-tests-speed', 8, 4, new Date(second).toISOString());
    writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
    const env = startLoop(cwd, { ...process.env, ...proxyEnv('state/red'), GH_TOKEN: 'gho_review' });
    const url = await serve(cwd, env);
    const page = await browser.newPage();
    onTestFinished(() => page.close());
    await page.goto(new URL('/analytics/', url).href);

    const bars = (metric: string) =>
      page
        .locator(`#analytics svg.chart[data-metric="${metric}"] rect[data-start]`)
        .evaluateAll(rects =>
          rects.map(rect => [Number((rect as SVGElement).dataset.start), Number((rect as SVGElement).dataset.value)]).filter(([, value]) => value !== 0),
        );

    await page.locator('#analytics button[data-zoom="minute"]').click({ timeout: WAIT_MS });
    await expect
      .poll(() => bars('merges'), { timeout: WAIT_MS })
      .toEqual([
        [first, 1],
        [second, 1],
      ]);
    expect(await bars('lines')).toEqual([
      [first, 10],
      [second, 4],
    ]);

    await page.locator('#analytics button[data-zoom="hour"]').click();
    await expect.poll(() => bars('merges'), { timeout: WAIT_MS }).toEqual([[hour.getTime() - 60 * MINUTE, 2]]);
    expect(await bars('lines')).toEqual([[hour.getTime() - 60 * MINUTE, 14]]);
  }, 90_000);
});

/**
 * The system tab charts each throughput metric from its events at their own minute, and the chart zooms: zoomed in it
 * shows one bar per minute, zoomed out it sums them into hours, days and weeks, in the machine's local time (#3214).
 * Kevin wanted the graphs closer to real time than a bar per day, so the bucket follows the zoom and is never fixed.
 * They are the tab's one set of charts, drawn by a chart library on a canvas rather than as hand-drawn SVG (#3259, #3207),
 * and each canvas names the buckets that hold something, so a reader without the picture gets the same numbers.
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
describe('Zoomable throughput charts on the system tab', () => {
  /**
   * Two pull requests merged a minute apart in the last local hour. Zoomed in to minutes, the merges chart has a bar of
   * one at each of their minutes and the lines chart their own lines. Zoomed out to hours, both fall in one bar that
   * starts at that local hour, holding their sum. Each chart, the queue's included (#3245), is drawn on its canvas, and
   * no hand-drawn SVG chart is left; the machines' flowcharts beside them are drawn by mermaid as SVG (#3764).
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
    await page.goto(new URL('/system/', url).href);

    const pad = (value: number) => String(value).padStart(2, '0');
    const local = (at: number) => {
      const date = new Date(at);
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    };
    const label = (metric: string) => page.locator(`#system figure[data-metric="${metric}"] canvas`).getAttribute('aria-label', { timeout: WAIT_MS });
    const drawn = () =>
      page.locator('#system figure[data-metric] canvas').evaluateAll(canvases =>
        canvases.map(canvas => {
          const { width, height } = canvas as HTMLCanvasElement;
          const pixels = (canvas as HTMLCanvasElement).getContext('2d')?.getImageData(0, 0, width, height).data ?? [];
          return width > 0 && [...pixels].some(value => value !== 0);
        }),
      );

    await page.locator('#system button[data-zoom="minute"]').click({ timeout: WAIT_MS });
    await expect.poll(() => label('merges'), { timeout: WAIT_MS }).toBe(`merges per minute: ${local(first)} 1, ${local(second)} 1`);
    expect(await label('lines')).toBe(`lines per minute: ${local(first)} 10, ${local(second)} 4`);
    await expect.poll(drawn, { timeout: WAIT_MS }).toEqual([true, true, true, true, true]);

    await page.locator('#system button[data-zoom="hour"]').click();
    await expect.poll(() => label('merges'), { timeout: WAIT_MS }).toBe(`merges per hour: ${local(hour.getTime() - 60 * MINUTE)} 2`);
    expect(await label('lines')).toBe(`lines per hour: ${local(hour.getTime() - 60 * MINUTE)} 14`);
    await expect.poll(drawn, { timeout: WAIT_MS }).toEqual([true, true, true, true, true]);
    expect(await page.locator('#system svg').evaluateAll(svgs => svgs.filter(svg => !svg.closest('figure.machine')).length)).toBe(0);
  }, 90_000);
});

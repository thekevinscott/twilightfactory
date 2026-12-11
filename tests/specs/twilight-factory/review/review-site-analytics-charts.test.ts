/**
 * The analytics tab graphs `tf throughput`'s week beside its table (#3207): merges and issues per day, lines changed
 * per day, the median gap between merges per day, and merges per hour, so a part day reads at its pace and doesn't
 * look like a drop. Each chart is drawn by a chart library on a canvas, and names the points it plots, so a reader
 * without the picture gets the same numbers.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 20_000;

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

/** Four charts sit beside the throughput table, each drawn and each naming what it plots. */
describe("tf throughput's week as charts on the analytics tab", () => {
  /**
   * Yesterday, a full day, two pull requests merged 90 minutes apart: 2 merges and 1 issue, 14 lines, a 90-minute gap
   * and 2 merges over 24 hours, 0.08 an hour. The table stays, and each chart's canvas has been drawn on.
   */
  test('Analytics charts merges and issues, lines, the median gap and merges per hour per day', async () => {
    const cwd = gitRepo();
    const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    merged(cwd, 'issue-5', 7, 10, `${day}T10:00:00Z`);
    merged(cwd, 'agent-tests-speed', 8, 4, `${day}T11:30:00Z`);
    writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
    const env = startLoop(cwd, { ...process.env, ...proxyEnv('state/red'), GH_TOKEN: 'gho_review' });
    const url = await serve(cwd, env);
    const page = await browser.newPage();
    onTestFinished(() => page.close());
    await page.goto(new URL('/analytics/', url).href);

    const charts = () =>
      page
        .locator('#analytics figure[data-chart]')
        .evaluateAll(figures => figures.map(figure => [(figure as HTMLElement).dataset.chart, figure.querySelector('canvas')?.getAttribute('aria-label')]));
    const label = day.slice(5);
    await expect.poll(charts, { timeout: WAIT_MS }).toEqual([
      ['activity', `merges and issues per day: ${label} merges 2 issues 1`],
      ['lines', `lines changed per day: ${label} 14`],
      ['gap', `median minutes between merges per day: ${label} 90`],
      ['pace', `merges per hour: ${label} 0.08`],
    ]);

    const drawn = () =>
      page.locator('#analytics figure[data-chart] canvas').evaluateAll(canvases =>
        canvases.map(canvas => {
          const { width, height } = canvas as HTMLCanvasElement;
          const pixels = (canvas as HTMLCanvasElement).getContext('2d')?.getImageData(0, 0, width, height).data ?? [];
          return width > 0 && [...pixels].some(value => value !== 0);
        }),
      );
    await expect.poll(drawn, { timeout: WAIT_MS }).toEqual([true, true, true, true]);
    expect(await page.locator('#analytics .throughput tr[data-day]').count()).toBe(1);
  }, 90_000);
});

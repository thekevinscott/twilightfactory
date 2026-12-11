/**
 * The analytics tab charts how long each issue took from being opened on GitHub to its merge on main, beside the other
 * throughput metrics, so Kevin sees it over time and not only per day (#3210). Each bar holds the median of the merges
 * in its bucket, read from the copy of the issues tf's loop keeps (#2693).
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

/** The time from an issue opening to its merge is charted like the other throughput metrics. */
describe('Issue-to-merge times on the analytics tab', () => {
  /**
   * The fixture's issue #2 opened on 2026-01-01. Its branch merged half an hour before the current local hour, so at the
   * hour zoom the lead chart has one bar, at that hour, holding the minutes from its opening to that merge.
   */
  test('The lead chart holds the minutes from an issue opening to its merge', async () => {
    const cwd = gitRepo();
    const hour = new Date();
    hour.setMinutes(0, 0, 0);
    const at = hour.getTime() - 30 * MINUTE;
    merged(cwd, 'issue-2', 7, 1, new Date(at).toISOString());
    writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
    const env = startLoop(cwd, { ...process.env, ...proxyEnv('issues-history'), GH_TOKEN: 'gho_review' });
    const url = await serve(cwd, env);
    const page = await browser.newPage();
    onTestFinished(() => page.close());
    await page.goto(new URL('/analytics/', url).href);

    const pad = (value: number) => String(value).padStart(2, '0');
    const local = (start: number) => {
      const date = new Date(start);
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    };
    const label = () => page.locator('#analytics figure[data-metric="lead"] canvas').getAttribute('aria-label', { timeout: WAIT_MS });

    await page.locator('#analytics button[data-zoom="hour"]').click({ timeout: WAIT_MS });
    const lead = Math.round((at - Date.parse('2026-01-01T00:00:00Z')) / MINUTE);
    await expect.poll(label, { timeout: WAIT_MS }).toBe(`lead per hour: ${local(hour.getTime() - 60 * MINUTE)} ${lead}`);
  }, 90_000);
});

/**
 * The system tab shows what `tf throughput` prints (#2826, from #1646): per day, the merges on main, the issues they
 * delivered, the lines they changed, the median gap between merges and the median wait from a pull request's last
 * push to its landing (#3217). Both read the merges on main the same way,
 * with nothing stored, so the tab and the command never disagree. The numbers live on their own tab, not on the
 * trains tab's main card, which shows only main's state (#2866). That tab was called analytics until #3238.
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

/** The numbers sit on the system tab, one row per day with merges, and main's card keeps to main's state. */
describe.skip("tf throughput's numbers on the system tab", () => {
  /**
   * Yesterday two pull requests merged 90 minutes apart, one from an issue's branch and one not: two merges, one issue,
   * their lines added up, a 1h30m gap and no wait, since each merged as it was pushed, as `tf throughput` prints them.
   * The trains tab's main card shows no table.
   */
  test('System shows merges, issues, lines, the median gap between merges and the median wait per day, and main does not', async () => {
    const cwd = gitRepo();
    const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    merged(cwd, 'issue-5', 7, 10, `${day}T10:00:00Z`);
    merged(cwd, 'agent-tests-speed', 8, 4, `${day}T11:30:00Z`);
    writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
    const env = startLoop(cwd, { ...process.env, ...proxyEnv('state/red'), GH_TOKEN: 'gho_review' });
    const url = await serve(cwd, env);
    const page = await browser.newPage();
    onTestFinished(() => page.close());
    await page.goto(new URL('/system/', url).href);

    const shown = () =>
      page
        .locator('#system .throughput tr[data-day]')
        .evaluateAll(rows =>
          rows.map(row => [
            (row as HTMLElement).dataset.day,
            ...[...row.querySelectorAll('[data-kind]')].map(cell => [(cell as HTMLElement).dataset.kind, cell.textContent]),
          ]),
        );
    await expect.poll(shown, { timeout: WAIT_MS }).toEqual([[day, ['merges', '2'], ['issues', '1'], ['lines', '14'], ['gap', '1h30m'], ['wait', '0m']]]);

    await page.locator('nav[aria-label="tabs"] a[data-tab="trains"]').click();
    await page.locator('section.main').waitFor({ timeout: WAIT_MS });
    expect(await page.locator('section.main .throughput').count()).toBe(0);
  }, 90_000);
});
